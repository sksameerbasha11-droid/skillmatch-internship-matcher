import { getSession, signIn, signOut } from "./auth.js";
import { fetchState, saveState } from "./api.js";

const tracks = ["Web Development", "Data", "Marketing", "Design"];
const subjects = ["Coding", "Aptitude", "Domain"];
let data = null;
let session = getSession();
let page = "dashboard";
let selectedInternship = null;
let activeTest = null;
let timerHandle = null;
let quizAnswers = [];
let quizIndex = 0;
let quizFinished = false;
let toastHandle = null;

function hydrateData(serverState) {
  const saved = serverState && typeof serverState === "object" ? serverState : {};
  return {
    ...saved,
    questions: {
      quiz: Array.isArray(saved.questions?.quiz) ? saved.questions.quiz : [],
      tests: Object.fromEntries(subjects.map((subject) => [subject, Array.isArray(saved.questions?.tests?.[subject]) ? saved.questions.tests[subject] : []])),
    },
    testTimeLimits: Object.fromEntries(subjects.map((subject) => [subject, saved.testTimeLimits?.[subject] || 3])),
    profiles: saved.profiles || {},
    internships: Array.isArray(saved.internships) ? saved.internships : [],
    results: Array.isArray(saved.results) ? saved.results : [],
    saved: Array.isArray(saved.saved) ? saved.saved : [],
    applications: Array.isArray(saved.applications) ? saved.applications : [],
  };
}

let saveQueue = Promise.resolve();
function persist() {
  const snapshot = structuredClone(data);
  saveQueue = saveQueue
    .catch(() => {})
    .then(() => saveState(snapshot, session))
    .catch((error) => {
      console.error("Could not save SkillMatch data.", error);
      showToast(`Save failed: ${error.message}`);
    });
}

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
}

function initials(name) {
  return (name || "S").split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase();
}

function currentProfile() {
  const key = session?.email || "student@skillmatch.demo";
  const profile = data.profiles?.[key] || { name: session?.name || "Student", email: key, tracks: [], scores: {} };
  profile.name = session?.name || profile.name;
  return profile;
}

function updateProfile(nextProfile) {
  data.profiles = data.profiles || {};
  data.profiles[session.email] = nextProfile;
  data.profileTracks = nextProfile.tracks;
  persist();
}

function fitScore(internship) {
  const profile = currentProfile();
  const scoreEntries = Object.entries(profile.scores || {});
  const skills = internship.skills.map((skill) => skill.toLowerCase());
  const relatedSubjects = skills.some((skill) => /javascript|react|css|coding|web/.test(skill)) ? ["Coding"] :
    skills.some((skill) => /data|python|excel|analyt/.test(skill)) ? ["Aptitude", "Domain"] :
      skills.some((skill) => /design|figma|ui|prototype|content|communication/.test(skill)) ? ["Domain"] : subjects;
  const tests = scoreEntries.filter(([subject]) => relatedSubjects.includes(subject)).map(([, score]) => score);
  const baseline = profile.tracks.length ? 48 : 36;
  const testScore = tests.length ? tests.reduce((sum, score) => sum + score, 0) / tests.length : 0;
  const trackBoost = profile.tracks.some((track) => internship.role.toLowerCase().includes(track.split(" ")[0].toLowerCase())) ? 14 : 0;
  return Math.min(98, Math.round(baseline + testScore * 0.38 + trackBoost));
}

function navItems() {
  if (session?.role === "admin") return [["admin", "Overview", "▦"], ["admin-internships", "Internships", "◇"], ["admin-questions", "Question bank", "☷"], ["admin-applications", "Applications", "✉"]];
  return [["dashboard", "Overview", "▦"], ["quiz", "Interest quiz", "✳"], ["tests", "Mock tests", "◷"], ["matches", "Find internships", "⌕"], ["applications", "My applications", "▤"]];
}

function renderLogin() {
  document.querySelector("#app").innerHTML = `
    <main class="login-layout">
      <section class="login-card">
        <a class="brand login-brand" href="#" aria-label="SkillMatch home"><span class="brand-mark">✳</span> skillmatch</a>
        <div class="login-copy"><span class="eyebrow">YOUR NEXT CHAPTER STARTS HERE</span><h1>Find work that<br><span>fits you.</span></h1><p>Discover what you're good at, grow your skills, and find internships that feel right.</p></div>
        <form id="login-form" class="login-form">
          <label>Your name<input name="name" placeholder="e.g. Alex Morgan" autocomplete="name" /></label>
          <label>Email address<input name="email" type="text" inputmode="email" placeholder="you@example.com" autocomplete="email" /></label>
          <label>Password<input name="password" type="password" placeholder="Anything works in demo mode" autocomplete="current-password" /></label>
          <button class="button button-primary button-wide" type="submit">Continue as student <span>→</span></button>
        </form>
        <button class="admin-link" data-action="demo-admin">Sign in as demo admin</button>
        <p class="login-note">Demo mode · any credentials work</p>
      </section>
      <aside class="login-art"><div class="art-orbit orbit-one"></div><div class="art-orbit orbit-two"></div><div class="art-star">✳</div><div class="art-note"><span>YOUR POTENTIAL, IN FOCUS</span><strong>Good things<br>are ahead.</strong><div class="art-bars"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></div></div><div class="art-caption">A little clarity can change everything.</div></aside>
    </main>`;
}

function shell(content) {
  const items = navItems();
  document.querySelector("#app").innerHTML = `
    <div class="app-shell">
      <aside class="sidebar">
        <a class="brand" href="#" data-page="${session.role === "admin" ? "admin" : "dashboard"}"><span class="brand-mark">✳</span> skillmatch</a>
        <div class="nav-caption">${session.role === "admin" ? "WORKSPACE" : "YOUR SPACE"}</div>
        <nav>${items.map(([id, label, icon]) => `<button class="nav-item ${page === id ? "active" : ""}" data-page="${id}"><span class="nav-icon">${icon}</span>${label}${id === "admin-applications" && data.applications.some((app) => app.status === "Applied") ? '<span class="nav-dot"></span>' : ""}</button>`).join("")}</nav>
        <div class="sidebar-bottom"><div class="help-card"><span>✦ A good fit is out there.</span><small>Keep learning. Keep exploring.</small></div><div class="user-block"><span class="avatar">${esc(initials(session.name))}</span><div class="user-copy"><strong>${esc(session.name)}</strong><small>${session.role === "admin" ? "Administrator" : "Student"}</small></div><button class="icon-button signout" title="Sign out" aria-label="Sign out" data-action="signout">↗</button></div></div>
      </aside>
      <main class="main-content"><header class="topbar"><div class="mobile-brand"><span class="brand-mark">✳</span> skillmatch</div><div class="breadcrumb">${session.role === "admin" ? "ADMIN WORKSPACE" : "STUDENT SPACE"} <span>/</span> ${esc((items.find(([id]) => id === page)?.[1]) || "Overview").toUpperCase()}</div><div class="topbar-right"><span class="status-pill"><i></i> Demo mode</span><span class="avatar avatar-small">${esc(initials(session.name))}</span><button class="icon-button topbar-signout" data-action="signout" aria-label="Sign out" title="Sign out">↗</button></div></header><section class="page-content">${content}</section></main>
    </div>
    <div id="toast" class="toast" role="status"></div>`;
  if (activeTest) startTimer();
}

function header(eyebrow, title, description, extra = "") {
  return `<div class="page-heading"><div><span class="eyebrow">${eyebrow}</span><h1>${title}</h1><p>${description}</p></div>${extra}</div>`;
}

function progressRing(score) {
  return `<div class="ring" style="--score:${score * 3.6}deg"><div><strong>${score}%</strong><small>profile</small></div></div>`;
}

function renderDashboard() {
  const profile = currentProfile();
  const testsDone = Object.keys(profile.scores || {}).length;
  const recommended = [...data.internships].sort((a, b) => fitScore(b) - fitScore(a)).slice(0, 2);
  const nextStep = !profile.tracks.length ? ["Take your interest quiz", "A few quick questions will help us find your direction.", "quiz", "Start quiz"] : testsDone < 2 ? ["Build your skill profile", "Try a short mock test to see where your strengths shine.", "tests", "Take a test"] : ["Explore your matches", "Your skill profile is ready. See what fits you.", "matches", "See matches"];
  return `${header("A FRESH START", `Good ${new Date().getHours() < 12 ? "morning" : "afternoon"}, ${esc(profile.name.split(" ")[0])} <span class="wave">✦</span>`, "Your next opportunity could be closer than you think.", '<span class="date-label">YOUR JOURNEY, YOUR PACE</span>')}
    <div class="welcome-banner"><div class="welcome-text"><span class="eyebrow">ONE STEP AT A TIME</span><h2>Small steps make<br>big possibilities.</h2><p>Build your profile and find internships that match the way you think.</p><button class="button button-light" data-page="${nextStep[2]}">${nextStep[3]} <span>→</span></button></div><div class="welcome-visual"><div class="welcome-circle"><span>✳</span></div><div class="welcome-label label-top">YOUR POTENTIAL</div><div class="welcome-label label-bottom">IN BLOOM <i>↗</i></div></div></div>
    <div class="section-title-row"><div><span class="eyebrow">YOUR PROGRESS</span><h2>Growing at your own pace</h2></div><button class="text-button" data-page="tests">View all tests →</button></div>
    <div class="stats-grid"><article class="stat-card stat-profile"><div class="stat-top"><span class="stat-icon">◉</span><span class="stat-label">Skill profile</span></div><div class="stat-profile-row">${progressRing(Math.round(testsDone ? Object.values(profile.scores).reduce((a, b) => a + b, 0) / testsDone : 0))}<div><strong>${testsDone ? `${testsDone} test${testsDone > 1 ? "s" : ""} completed` : "Just getting started"}</strong><p>${testsDone ? "Your results shape your matches." : "Take a test to discover your strengths."}</p></div></div></article><article class="stat-card"><div class="stat-top"><span class="stat-icon icon-lilac">✳</span><span class="stat-label">Career interests</span></div><strong class="stat-number">${profile.tracks.length || "—"}</strong><p>${profile.tracks.length ? profile.tracks.join(" · ") : "Take the quiz to explore your direction."}</p><button class="text-button" data-page="quiz">${profile.tracks.length ? "Retake quiz" : "Take the quiz"} →</button></article><article class="stat-card"><div class="stat-top"><span class="stat-icon icon-peach">◇</span><span class="stat-label">Your applications</span></div><strong class="stat-number">${data.applications.filter((a) => a.email === session.email).length}</strong><p>Saved opportunities and applications in one place.</p><button class="text-button" data-page="applications">Track applications →</button></article></div>
    <div class="section-title-row recommended-title"><div><span class="eyebrow">A PLACE TO START</span><h2>Opportunities to explore</h2></div><button class="text-button" data-page="matches">See all internships →</button></div>
    <div class="opportunity-list">${recommended.map((item) => internshipCard(item, true)).join("")}</div>`;
}

function internshipCard(item, compact = false) {
  const saved = data.saved.some((entry) => entry.email === session.email && entry.internshipId === item.id);
  return `<article class="internship-card ${compact ? "compact-card" : ""}"><div class="company-mark">${esc(item.company.slice(0, 1))}</div><div class="internship-info"><div class="company-line">${esc(item.company)} <span class="work-type">${item.applyType === "in-app" ? "IN-APP" : "EXTERNAL"}</span></div><h3>${esc(item.role)}</h3><div class="internship-meta"><span>⌖ ${esc(item.location)}</span><span>Skills: ${item.skills.map(esc).join(", ")}</span></div>${compact ? "" : `<div class="skill-chips">${item.skills.map((skill) => `<span>${esc(skill)}</span>`).join("")}</div>`}</div><div class="match-column"><span class="fit-badge">${fitScore(item)}% fit</span><button class="text-button" data-action="details" data-id="${esc(item.id)}">View details →</button></div><button class="save-button ${saved ? "saved" : ""}" title="${saved ? "Unsave" : "Save"} internship" data-action="save" data-id="${esc(item.id)}">${saved ? "♥" : "♡"}</button></article>`;
}

function renderQuiz() {
  if (data.questions.quiz.length === 0) return `${header("GET TO KNOW YOU", "Your interest quiz", "There are no quiz questions right now. Check back soon.")}<div class="empty-state">Your admin can add questions in the question bank.</div>`;
  return `${header("GET TO KNOW YOU", "What sparks your curiosity?", "Choose what feels most like you. There are no wrong answers.")}
    <div class="quiz-layout"><div class="quiz-main"><div class="quiz-progress"><span>QUESTION <b id="quiz-step">1</b> OF ${data.questions.quiz.length}</span><div class="progress-track"><i id="quiz-progress" style="width:${100 / data.questions.quiz.length}%"></i></div></div><div id="quiz-question" class="quiz-question"></div><div class="quiz-controls"><button class="button button-secondary" data-action="quiz-back" id="quiz-back" disabled>← Back</button><button class="button button-primary" data-action="quiz-next" id="quiz-next" disabled>Continue →</button></div></div><aside class="quiz-aside"><span class="aside-spark">✳</span><h3>Follow what<br>feels interesting.</h3><p>Your answers help us suggest a few career tracks to explore. Think of them as a starting point, not a limit.</p></aside></div>`;
}

function renderQuizQuestion() {
  const root = document.querySelector("#quiz-question");
  if (!root) return;
  const question = data.questions.quiz[quizIndex];
  if (!question) return;
  const index = quizIndex;
  document.querySelector("#quiz-step").textContent = index + 1;
  document.querySelector("#quiz-progress").style.width = `${((index + 1) / data.questions.quiz.length) * 100}%`;
  root.innerHTML = `<span class="eyebrow">QUESTION ${String(index + 1).padStart(2, "0")}</span><h2>${esc(question.question)}</h2><div class="answer-options">${question.options.map((option, i) => `<button class="answer-option ${quizAnswers[index] === i ? "selected" : ""}" data-action="quiz-answer" data-index="${i}"><span class="option-letter">${String.fromCharCode(65 + i)}</span>${esc(option)}<span class="option-check">✓</span></button>`).join("")}</div>`;
  document.querySelector("#quiz-back").disabled = index === 0;
  document.querySelector("#quiz-next").disabled = quizAnswers[index] === undefined;
  document.querySelector("#quiz-next").textContent = index === data.questions.quiz.length - 1 ? "See my results →" : "Continue →";
}

function renderQuizResult() {
  const counts = [0, 0, 0, 0];
  quizAnswers.forEach((answer) => { if (answer !== undefined) counts[answer] += 1; });
  const suggested = tracks.filter((_, i) => counts[i] > 0).sort((a, b) => counts[tracks.indexOf(b)] - counts[tracks.indexOf(a)]).slice(0, 2);
  const picked = suggested.length ? suggested : [tracks[0]];
  return `${header("YOUR RESULTS", "A few paths to explore", "These tracks reflect what caught your attention. You can always change direction.")}
    <div class="results-panel"><span class="results-star">✳</span><h2>Curiosity looks good on you.</h2><p>Based on your answers, you might enjoy exploring:</p><div class="track-cards">${picked.map((track) => `<div class="track-card"><span>${track === "Web Development" ? "⌘" : track === "Data" ? "▥" : track === "Marketing" ? "↗" : "✧"}</span><strong>${esc(track)}</strong><small>Suggested career track</small></div>`).join("")}</div><button class="button button-primary" data-action="save-quiz">Save my interests →</button></div>`;
}

function renderTests() {
  const profile = currentProfile();
  if (activeTest) return renderActiveTest();
  return `${header("PRACTICE & GROW", "Mock tests", "Short, friendly practice tests help reveal the skills you already have.")}
    ${!profile.tracks.length ? '<div class="notice-card"><span>✳</span><p><strong>Start with your interests.</strong> Take the interest quiz to get personalized suggestions for your next tests.</p><button class="text-button" data-page="quiz">Take the quiz →</button></div>' : ""}
    <div class="test-grid">${subjects.map((subject, i) => {
      const score = profile.scores?.[subject];
      return `<article class="test-card"><div class="test-icon test-icon-${i}">${["⌘", "◷", "✳"][i]}</div><span class="test-category">${i === 0 ? "TECHNICAL" : i === 1 ? "REASONING" : "FOUNDATION"}</span><h3>${esc(subject)} skills</h3><p>${subject === "Coding" ? "Explore the building blocks of the web and programming." : subject === "Aptitude" ? "Try patterns, logic, and practical problem-solving." : "Check your understanding of everyday work concepts."}</p><div class="test-details"><span>◷ &nbsp;${data.testTimeLimits?.[subject] || 3} minutes</span><span>☷ &nbsp;${data.questions.tests[subject]?.length || 0} questions</span></div>${score !== undefined ? `<div class="last-score"><span>Latest result</span><strong>${score}%</strong></div>` : ""}<button class="button ${score !== undefined ? "button-secondary" : "button-primary"} button-wide" data-action="start-test" data-subject="${esc(subject)}" ${!data.questions.tests[subject]?.length ? "disabled" : ""}>${score !== undefined ? "Try again" : "Start test"} <span>→</span></button></article>`;
    }).join("")}</div><div class="notice-card soft-notice"><span>♡</span><p>Practice is for learning, not judging. Your results are private and only help us find better matches.</p></div>`;
}

function renderActiveTest() {
  const questions = data.questions.tests[activeTest.subject] || [];
  if (!questions.length) return `<div class="empty-state">No questions available.</div>`;
  const question = questions[activeTest.index];
  return `<div class="test-runner"><div class="runner-top"><button class="text-button" data-action="exit-test">← Exit test</button><div class="timer" id="timer">03:00</div></div><div class="runner-progress"><span>${esc(activeTest.subject.toUpperCase())} TEST</span><span>${activeTest.index + 1} / ${questions.length}</span></div><div class="progress-track"><i style="width:${((activeTest.index + 1) / questions.length) * 100}%"></i></div><div class="runner-question"><span class="eyebrow">QUESTION ${String(activeTest.index + 1).padStart(2, "0")}</span><h1>${esc(question.question)}</h1><div class="answer-options">${question.options.map((option, index) => `<button class="answer-option ${activeTest.answer === index ? "selected" : ""}" data-action="test-answer" data-index="${index}"><span class="option-letter">${String.fromCharCode(65 + index)}</span>${esc(option)}<span class="option-check">✓</span></button>`).join("")}</div></div><div class="runner-footer"><span>Your progress is saved when you finish.</span><button class="button button-primary" data-action="test-next" ${activeTest.answer === undefined ? "disabled" : ""}>${activeTest.index === questions.length - 1 ? "Finish test" : "Next question"} →</button></div></div>`;
}

function renderMatches() {
  const sorted = [...data.internships].sort((a, b) => fitScore(b) - fitScore(a));
  return `${header("MADE FOR YOUR NEXT STEP", "Internships worth a look", "Ranked by how well each opportunity matches your skills and interests.", '<button class="button button-secondary" data-page="tests">Improve my profile ↗</button>')}
    ${!currentProfile().tracks.length ? '<div class="notice-card"><span>✳</span><p><strong>Personalize your matches.</strong> Take the interest quiz and mock tests to get more meaningful fit scores.</p><button class="text-button" data-page="quiz">Build my profile →</button></div>' : ""}
    <div class="match-summary"><span><strong>${sorted.length}</strong> opportunities</span><span>Sorted by best fit <span class="sort-arrow">↓</span></span></div><div class="opportunity-list">${sorted.length ? sorted.map((item) => internshipCard(item)).join("") : '<div class="empty-state">No internships listed yet. Check back soon.</div>'}</div>`;
}

function renderApplications() {
  const profile = currentProfile();
  const saved = data.saved.filter((item) => item.email === session.email);
  const applications = data.applications.filter((item) => item.email === session.email);
  return `${header("KEEP IT ALL TOGETHER", "Your opportunities", "Track the internships you’ve saved and applied to.")}
    <div class="tracker-tabs"><button class="tracker-tab active" data-action="tracker-tab" data-tab="applications">Applications <span>${applications.length}</span></button><button class="tracker-tab" data-action="tracker-tab" data-tab="saved">Saved <span>${saved.length}</span></button></div><div class="tracker-content" id="tracker-content">${renderTrackerList("applications", applications, saved)}</div>`;
}

function renderTrackerList(tab, applications, saved) {
  const records = tab === "saved" ? saved.map((item) => ({ ...item, internship: data.internships.find((job) => job.id === item.internshipId), status: "Saved" })) : applications.map((item) => ({ ...item, internship: data.internships.find((job) => job.id === item.internshipId) }));
  if (!records.length) return `<div class="empty-state"><span>♡</span><h3>${tab === "saved" ? "No saved internships just yet" : "Your next step starts here"}</h3><p>${tab === "saved" ? "Save opportunities you like and they’ll show up here." : "When you apply, you can track every update here."}</p><button class="button button-secondary" data-page="matches">Explore internships →</button></div>`;
  return `<div class="tracker-list">${records.map((record) => `<article class="tracker-card"><div class="company-mark">${esc(record.internship?.company?.slice(0, 1) || "?")}</div><div class="tracker-info"><span>${esc(record.internship?.company || "Listing no longer available")}</span><h3>${esc(record.internship?.role || "")}</h3><small>${esc(record.internship?.location || "")} · ${record.date ? new Date(record.date).toLocaleDateString() : "Saved"}</small>${record.message ? `<p class="application-message">“${esc(record.message)}”</p>` : ""}</div><div class="tracker-actions"><span class="status-tag status-${(record.status || "").toLowerCase().replace(/\s/g, "-")}">${esc(record.status)}</span>${record.status === "Saved" ? `<button class="text-button" data-action="details" data-id="${esc(record.internshipId)}">View →</button>` : record.external ? `<select class="status-select" data-action="external-status" data-id="${esc(record.id)}">${["Applied", "In Review", "Accepted", "Rejected"].map((status) => `<option ${status === record.status ? "selected" : ""}>${status}</option>`).join("")}</select>` : ""}</div></article>`).join("")}</div>`;
}

function renderAdmin() {
  const pending = data.applications.filter((item) => item.status === "Applied").length;
  return `${header("ADMIN WORKSPACE", "A clearer view of talent.", "Manage opportunities, assessments, and student applications.", '<span class="admin-badge">✦ ADMIN</span>')}
    <div class="admin-stats"><article><span>LIVE OPPORTUNITIES</span><strong>${data.internships.length}</strong><small>Across all career paths</small></article><article><span>APPLICATIONS TO REVIEW</span><strong>${pending}</strong><small>${pending ? "Ready for your attention" : "You’re all caught up"}</small></article><article><span>QUESTION BANK</span><strong>${data.questions.quiz.length + Object.values(data.questions.tests).reduce((sum, list) => sum + list.length, 0)}</strong><small>Quiz and assessment questions</small></article></div>
    <div class="admin-home-grid"><article class="admin-panel"><div class="panel-heading"><div><span class="eyebrow">RECENT ACTIVITY</span><h2>Applications to review</h2></div><button class="text-button" data-page="admin-applications">View all →</button></div>${pending ? data.applications.filter((item) => item.status === "Applied").slice(0, 3).map((item) => `<div class="admin-row"><span class="avatar">${esc(initials(item.name))}</span><div><strong>${esc(item.name)}</strong><small>${esc(item.role)} · ${esc(item.company)}</small></div><span class="status-tag status-applied">Applied</span></div>`).join("") : '<div class="admin-empty">No new applications right now. New submissions will appear here.</div>'}</article><article class="admin-panel quick-actions"><span class="eyebrow">QUICK ACTIONS</span><h2>Keep things moving.</h2><button class="quick-link" data-page="admin-internships"><span>＋</span><div><strong>Add an opportunity</strong><small>Share an internship with students</small></div><b>→</b></button><button class="quick-link" data-page="admin-questions"><span>☷</span><div><strong>Manage questions</strong><small>Keep assessments fresh and useful</small></div><b>→</b></button></article></div>`;
}

function renderAdminInternships() {
  return `${header("OPPORTUNITIES", "Internship listings", "Create and manage the opportunities students can discover.", '<button class="button button-primary" data-action="new-internship">＋ Add internship</button>')}
    <div class="admin-table">${data.internships.length ? data.internships.map((item) => `<div class="admin-listing"><div class="company-mark">${esc(item.company.slice(0, 1))}</div><div><strong>${esc(item.role)}</strong><small>${esc(item.company)} · ${esc(item.location)}</small></div><span class="work-type">${item.applyType === "in-app" ? "IN-APP" : "EXTERNAL"}</span><div class="listing-actions"><button class="text-button" data-action="edit-internship" data-id="${esc(item.id)}">Edit</button><button class="delete-button" data-action="delete-internship" data-id="${esc(item.id)}">Delete</button></div></div>`).join("") : '<div class="empty-state">No internships listed. Add your first opportunity.</div>'}</div>`;
}

function renderAdminQuestions() {
  const banks = [["quiz", "Interest quiz", data.questions.quiz], ...subjects.map((subject) => [subject, `${subject} mock test`, data.questions.tests[subject] || []])];
  return `${header("ASSESSMENTS", "Question bank", "Add and remove questions for the interest quiz and mock tests.", '<button class="button button-primary" data-action="new-question">＋ Add question</button>')}
    <div class="question-bank-grid">${banks.map(([key, title, questions]) => `<article class="admin-panel bank-panel"><div class="panel-heading"><div><span class="eyebrow">${questions.length} QUESTION${questions.length === 1 ? "" : "S"}</span><h2>${esc(title)}</h2></div></div>${questions.length ? questions.map((question, index) => `<div class="question-row"><span class="question-number">${String(index + 1).padStart(2, "0")}</span><div><strong>${esc(question.question)}</strong><small>${question.options.map(esc).join(" · ")}</small></div><button class="delete-button" data-action="delete-question" data-bank="${esc(key)}" data-index="${index}" aria-label="Delete question">×</button></div>`).join("") : '<div class="admin-empty">No questions here yet.</div>'}</article>`).join("")}</div>`;
}

function renderAdminApplications() {
  const records = [...data.applications].sort((a, b) => new Date(b.date) - new Date(a.date));
  return `${header("STUDENT SUBMISSIONS", "Application review", "Review student profiles and decide what happens next.")}
    ${records.length ? `<div class="review-list">${records.map((item) => {
      const profile = data.profiles?.[item.email] || { tracks: [], scores: {} };
      return `<article class="review-card"><div class="review-header"><div class="avatar">${esc(initials(item.name))}</div><div class="review-student"><h3>${esc(item.name)}</h3><span>${esc(item.email)} · ${esc(item.company)} · ${esc(item.role)}</span></div><span class="status-tag status-${item.status.toLowerCase().replace(/\s/g, "-")}">${esc(item.status)}</span></div><div class="review-body"><div><span class="eyebrow">CAREER INTERESTS</span><p>${profile.tracks?.map(esc).join(" · ") || "Not completed yet"}</p></div><div><span class="eyebrow">MOCK TEST SCORES</span><p>${Object.entries(profile.scores || {}).map(([subject, score]) => `${esc(subject)} ${score}%`).join(" · ") || "No tests taken"}</p></div><div class="review-message"><span class="eyebrow">STUDENT MESSAGE</span><p>${esc(item.message)}</p></div></div>${["Applied", "In Review"].includes(item.status) ? `<div class="review-actions">${item.status === "Applied" ? '<button class="button button-secondary" data-action="application-status" data-id="' + esc(item.id) + '" data-status="In Review">Mark in review</button>' : ""}<button class="button button-secondary" data-action="application-status" data-id="${esc(item.id)}" data-status="Rejected">Decline</button><button class="button button-primary" data-action="application-status" data-id="${esc(item.id)}" data-status="Accepted">${item.status === "Applied" ? "Forward to employer" : "Mark accepted"} →</button></div>` : ""}</article>`;
    }).join("")}</div>` : '<div class="empty-state"><span>✉</span><h3>No applications yet</h3><p>In-app student submissions will be ready for review here.</p></div>'}`;
}

function render() {
  if (!session) return renderLogin();
  if (session.role === "admin" && !page.startsWith("admin")) page = "admin";
  if (session.role !== "admin" && page.startsWith("admin")) page = "dashboard";
  const pages = {
    dashboard: renderDashboard, quiz: () => activeTest ? renderTests() : (quizFinished ? renderQuizResult() : renderQuiz()),
    tests: renderTests, matches: renderMatches, applications: renderApplications, admin: renderAdmin,
    "admin-internships": renderAdminInternships, "admin-questions": renderAdminQuestions, "admin-applications": renderAdminApplications,
  };
  shell((pages[page] || renderDashboard)());
  if (page === "quiz" && !quizFinished && data.questions.quiz.length) renderQuizQuestion();
}

function showToast(message) {
  const toast = document.querySelector("#toast");
  if (!toast) return;
  toast.textContent = message;
  toast.classList.add("visible");
  clearTimeout(toastHandle);
  toastHandle = setTimeout(() => toast.classList.remove("visible"), 2600);
}

function saveQuiz() {
  const counts = [0, 0, 0, 0];
  quizAnswers.forEach((answer) => { if (answer !== undefined) counts[answer] += 1; });
  const suggested = tracks.filter((_, i) => counts[i]).sort((a, b) => counts[tracks.indexOf(b)] - counts[tracks.indexOf(a)]).slice(0, 2);
  const profile = currentProfile();
  profile.tracks = suggested.length ? suggested : [tracks[0]];
  updateProfile(profile);
  quizAnswers = [];
  quizIndex = 0;
  quizFinished = false;
  page = "dashboard";
  render();
  showToast("Your interests have been saved.");
}

function startTimer() {
  if (timerHandle) clearInterval(timerHandle);
  const durationMinutes = data.testTimeLimits?.[activeTest.subject] || 3;
  const expiresAt = activeTest.startedAt + durationMinutes * 60 * 1000;
  const tick = () => {
    if (!activeTest) return;
    const remaining = Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000));
    const timer = document.querySelector("#timer");
    if (timer) {
      timer.textContent = `${String(Math.floor(remaining / 60)).padStart(2, "0")}:${String(remaining % 60).padStart(2, "0")}`;
      timer.classList.toggle("timer-warning", remaining <= 30);
    }
    if (!remaining) finishTest();
  };
  tick();
  timerHandle = setInterval(tick, 1000);
}

function finishTest() {
  if (!activeTest) return;
  clearInterval(timerHandle);
  const questions = data.questions.tests[activeTest.subject] || [];
  const correct = activeTest.answers.reduce((sum, answer, index) => sum + (answer === questions[index]?.answer ? 1 : 0), 0);
  const score = Math.round((correct / Math.max(questions.length, 1)) * 100);
  const profile = currentProfile();
  profile.scores = { ...profile.scores, [activeTest.subject]: score };
  updateProfile(profile);
  data.results.push({ email: session.email, subject: activeTest.subject, score, date: new Date().toISOString() });
  persist();
  activeTest = null;
  page = "tests";
  render();
  showToast(`Test complete — you scored ${score}%.`);
}

function openModal(title, body, submitLabel = "Save changes") {
  document.querySelector("#modal-root")?.remove();
  document.body.insertAdjacentHTML("beforeend", `<div class="modal-backdrop" id="modal-root"><section class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title"><div class="modal-heading"><h2 id="modal-title">${esc(title)}</h2><button class="icon-button" data-action="close-modal" aria-label="Close">×</button></div>${body}<div class="modal-actions"><button class="button button-secondary" data-action="close-modal">Cancel</button><button class="button button-primary" type="submit" form="modal-form">${esc(submitLabel)} →</button></div></section></div>`);
  document.querySelector("#modal-root").addEventListener("click", (event) => { if (event.target.id === "modal-root") event.target.remove(); });
}

function editInternship(item = {}) {
  const isEdit = Boolean(item.id);
  openModal(isEdit ? "Edit internship" : "Add an internship", `<form id="modal-form" class="modal-form"><label>Company<input required name="company" value="${esc(item.company)}" /></label><label>Role<input required name="role" value="${esc(item.role)}" /></label><label>Required skills <small>Separate skills with commas</small><input required name="skills" value="${esc(item.skills?.join(", "))}" placeholder="JavaScript, teamwork" /></label><label>Location<input required name="location" value="${esc(item.location)}" placeholder="Remote or city" /></label><label>Description<textarea required name="description" rows="3">${esc(item.description)}</textarea></label><label>Apply method<select name="applyType"><option value="in-app" ${item.applyType !== "external" ? "selected" : ""}>In-app application</option><option value="external" ${item.applyType === "external" ? "selected" : ""}>External link</option></select></label><label class="external-field">External apply URL<input name="externalUrl" type="url" value="${esc(item.externalUrl)}" placeholder="https://…" /></label><input type="hidden" name="id" value="${esc(item.id)}" /></form>`);
}

function addQuestion() {
  openModal("Add a question", `<form id="modal-form" class="modal-form"><label>Question bank<select name="bank"><option value="quiz">Interest quiz</option>${subjects.map((subject) => `<option value="${esc(subject)}">${esc(subject)} mock test</option>`).join("")}</select></label><label>Question<input required name="question" /></label><label>Answer options <small>Enter four options, one per line</small><textarea name="options" required rows="4" placeholder="First option&#10;Second option&#10;Third option&#10;Fourth option"></textarea></label><label class="correct-field">Correct answer<select name="answer"><option value="0">Option A</option><option value="1">Option B</option><option value="2">Option C</option><option value="3">Option D</option></select></label><label class="time-limit-field">Test time limit (minutes)<input name="timeLimit" type="number" min="1" max="60" step="1" value="${data.testTimeLimits?.Coding || 3}" /></label></form>`);
  document.querySelector(".correct-field")?.classList.add("hidden");
  document.querySelector(".time-limit-field")?.classList.add("hidden");
}

function showInternship(item) {
  selectedInternship = item.id;
  const saved = data.saved.some((entry) => entry.email === session.email && entry.internshipId === item.id);
  document.querySelector("#modal-root")?.remove();
  document.body.insertAdjacentHTML("beforeend", `<div class="modal-backdrop" id="modal-root"><section class="modal detail-modal" role="dialog" aria-modal="true" aria-labelledby="modal-title"><div class="modal-heading"><span class="work-type">${item.applyType === "in-app" ? "IN-APP APPLICATION" : "EXTERNAL APPLICATION"}</span><button class="icon-button" data-action="close-modal" aria-label="Close">×</button></div><div class="detail-company"><div class="company-mark">${esc(item.company.slice(0, 1))}</div><div><h2 id="modal-title">${esc(item.role)}</h2><p>${esc(item.company)} · ${esc(item.location)}</p></div></div><div class="detail-fit"><span class="fit-badge">${fitScore(item)}% fit</span><span>Based on your interests and skill profile</span></div><h3>About this opportunity</h3><p class="detail-description">${esc(item.description)}</p><h3>Skills you'll use</h3><div class="skill-chips">${item.skills.map((skill) => `<span>${esc(skill)}</span>`).join("")}</div><div class="detail-actions"><button class="button button-secondary" data-action="save" data-id="${esc(item.id)}">${saved ? "♥ Saved" : "♡ Save internship"}</button>${item.applyType === "in-app" ? `<button class="button button-primary" data-action="apply">Apply in-app →</button>` : `<a class="button button-primary" href="${esc(item.externalUrl || "#")}" target="_blank" rel="noopener noreferrer" data-action="external-apply">Apply externally ↗</a>`}</div></section></div>`);
  document.querySelector("#modal-root").addEventListener("click", (event) => { if (event.target.id === "modal-root") event.target.remove(); });
}

function applyToInternship(item) {
  openModal("Send your application", `<form id="modal-form" class="modal-form"><p class="form-intro">Your skill profile and test scores will be shared with the admin for review.</p><label>Short message<textarea name="message" rows="4" required maxlength="600" placeholder="Tell us why this opportunity interests you…"></textarea></label></form>`, "Submit application");
  document.querySelector("#modal-form").dataset.applicationFor = item.id;
}

document.addEventListener("submit", async (event) => {
  if (event.target.getAttribute("id") === "login-form") {
    event.preventDefault();
    const form = new FormData(event.target);
    try {
      session = await signIn({ name: form.get("name"), email: form.get("email"), role: "student" });
      page = "dashboard";
      render();
    } catch (error) {
      const note = document.querySelector(".login-note");
      if (note) note.textContent = `Could not connect to SkillMatch: ${error.message}`;
    }
  } else if (event.target.getAttribute("id") === "modal-form") {
    event.preventDefault();
    const form = new FormData(event.target);
    if (event.target.dataset.applicationFor) {
      const internship = data.internships.find((item) => item.id === event.target.dataset.applicationFor);
      if (!internship) return showToast("This internship is no longer available.");
      data.applications.push({ id: `app-${Date.now()}`, internshipId: internship.id, email: session.email, name: session.name, company: internship.company, role: internship.role, message: form.get("message").trim(), status: "Applied", date: new Date().toISOString(), external: false });
      persist();
      document.querySelector("#modal-root").remove();
      page = "applications";
      render();
      showToast("Your application has been sent.");
      return;
    }
    if (form.has("company")) {
      const item = { id: form.get("id") || `intern-${Date.now()}`, company: form.get("company").trim(), role: form.get("role").trim(), skills: form.get("skills").split(",").map((skill) => skill.trim()).filter(Boolean), location: form.get("location").trim(), description: form.get("description").trim(), applyType: form.get("applyType"), externalUrl: form.get("externalUrl").trim() };
      if (item.applyType === "external" && !item.externalUrl) return showToast("Add an external apply URL.");
      if (item.applyType === "external") {
        let applyUrl;
        try {
          applyUrl = new URL(item.externalUrl);
        } catch {
          return showToast("Use a valid HTTP or HTTPS apply URL.");
        }
        if (!["http:", "https:"].includes(applyUrl.protocol)) return showToast("Use a valid HTTP or HTTPS apply URL.");
      }
      const index = data.internships.findIndex((entry) => entry.id === item.id);
      if (index >= 0) data.internships[index] = item; else data.internships.unshift(item);
      persist();
      document.querySelector("#modal-root").remove();
      render();
      showToast(index >= 0 ? "Internship updated." : "Internship added.");
      return;
    }
    const question = { question: form.get("question").trim(), options: form.get("options").split("\n").map((option) => option.trim()).filter(Boolean) };
    if (question.options.length < 2) return showToast("Add at least two answer options.");
    const bank = form.get("bank");
    if (bank === "quiz") data.questions.quiz.push(question);
    else {
      const timeLimit = Number(form.get("timeLimit"));
      if (!Number.isInteger(timeLimit) || timeLimit < 1 || timeLimit > 60) return showToast("Set a test time limit between 1 and 60 minutes.");
      const answer = Number(form.get("answer"));
      if (!Number.isInteger(answer) || answer < 0 || answer >= question.options.length) {
        return showToast("Choose a correct answer that matches an entered option.");
      }
      data.questions.tests[bank].push({ ...question, answer });
      data.testTimeLimits[bank] = timeLimit;
    }
    persist();
    document.querySelector("#modal-root").remove();
    render();
    showToast("Question added to the bank.");
  }
});

document.addEventListener("click", async (event) => {
  const pageButton = event.target.closest("[data-page]");
  if (pageButton) { event.preventDefault(); page = pageButton.dataset.page; activeTest = null; clearInterval(timerHandle); quizAnswers = []; quizIndex = 0; quizFinished = false; render(); return; }
  const button = event.target.closest("[data-action]");
  if (!button) return;
  const { action, id } = button.dataset;
  if (action === "retry-server") { initialize(); }
  else if (action === "demo-admin") {
    try {
      session = await signIn({ role: "admin" });
      page = "admin";
      render();
    } catch (error) {
      const note = document.querySelector(".login-note");
      if (note) note.textContent = `Could not connect to SkillMatch: ${error.message}`;
    }
  }
  else if (action === "signout") {
    try {
      await signOut();
    } catch (error) {
      console.error("Could not notify the server about sign out.", error);
    } finally {
      session = null;
      page = "dashboard";
      activeTest = null;
      clearInterval(timerHandle);
      render();
    }
  }
  else if (action === "quiz-answer") { quizAnswers[quizIndex] = Number(button.dataset.index); renderQuizQuestion(); }
  else if (action === "quiz-back") { if (quizIndex > 0) quizIndex -= 1; renderQuizQuestion(); }
  else if (action === "quiz-next") { if (quizAnswers[quizIndex] === undefined) return; if (quizIndex === data.questions.quiz.length - 1) { quizFinished = true; render(); } else { quizIndex += 1; renderQuizQuestion(); } }
  else if (action === "save-quiz") saveQuiz();
  else if (action === "start-test") { activeTest = { subject: button.dataset.subject, index: 0, answer: undefined, answers: [], startedAt: Date.now() }; page = "tests"; render(); }
  else if (action === "test-answer") { activeTest.answer = Number(button.dataset.index); render(); }
  else if (action === "test-next") { activeTest.answers[activeTest.index] = activeTest.answer; if (activeTest.index >= data.questions.tests[activeTest.subject].length - 1) finishTest(); else { activeTest.index += 1; activeTest.answer = undefined; render(); } }
  else if (action === "exit-test") { if (confirm("Exit this test? Your answers won't be saved.")) { activeTest = null; clearInterval(timerHandle); render(); } }
  else if (action === "details") { const item = data.internships.find((entry) => entry.id === id); if (item) showInternship(item); }
  else if (action === "save") { const index = data.saved.findIndex((entry) => entry.email === session.email && entry.internshipId === id); if (index >= 0) data.saved.splice(index, 1); else data.saved.push({ id: `saved-${Date.now()}`, email: session.email, internshipId: id, date: new Date().toISOString() }); persist(); render(); const item = data.internships.find((entry) => entry.id === id); if (item && document.querySelector("#modal-root")) showInternship(item); showToast(index >= 0 ? "Removed from saved internships." : "Internship saved."); }
  else if (action === "apply") { const item = data.internships.find((entry) => entry.id === selectedInternship); if (item) applyToInternship(item); }
  else if (action === "external-apply") { const item = data.internships.find((entry) => entry.id === selectedInternship); if (item && !data.applications.some((app) => app.email === session.email && app.internshipId === item.id)) { data.applications.push({ id: `app-${Date.now()}`, internshipId: item.id, email: session.email, name: session.name, company: item.company, role: item.role, message: "", status: "Applied", date: new Date().toISOString(), external: true }); persist(); } }
  else if (action === "tracker-tab") { document.querySelectorAll(".tracker-tab").forEach((tab) => tab.classList.toggle("active", tab === button)); document.querySelector("#tracker-content").innerHTML = renderTrackerList(button.dataset.tab, data.applications.filter((app) => app.email === session.email), data.saved.filter((item) => item.email === session.email)); }
  else if (action === "new-internship") editInternship()
  else if (action === "edit-internship") { const item = data.internships.find((entry) => entry.id === id); if (item) editInternship(item); }
  else if (action === "delete-internship") { if (confirm("Delete this internship listing?")) { data.internships = data.internships.filter((item) => item.id !== id); persist(); render(); showToast("Internship deleted."); } }
  else if (action === "new-question") addQuestion()
  else if (action === "delete-question") { if (!confirm("Delete this question?")) return; const bank = button.dataset.bank; const list = bank === "quiz" ? data.questions.quiz : data.questions.tests[bank]; list.splice(Number(button.dataset.index), 1); persist(); render(); showToast("Question deleted."); }
  else if (action === "application-status") { const record = data.applications.find((app) => app.id === id); if (record) { record.status = button.dataset.status; persist(); render(); showToast(`Application marked ${record.status.toLowerCase()}.`); } }
  else if (action === "close-modal") document.querySelector("#modal-root")?.remove();
});

document.addEventListener("change", (event) => {
  if (event.target.name === "applyType") document.querySelector(".external-field")?.classList.toggle("hidden", event.target.value !== "external");
  if (event.target.name === "bank") {
    const isQuiz = event.target.value === "quiz";
    document.querySelector(".correct-field")?.classList.toggle("hidden", isQuiz);
    document.querySelector(".time-limit-field")?.classList.toggle("hidden", isQuiz);
    if (!isQuiz) document.querySelector('[name="timeLimit"]').value = data.testTimeLimits?.[event.target.value] || 3;
  }
  if (event.target.matches('[data-action="external-status"]')) {
    const record = data.applications.find((app) => app.id === event.target.dataset.id);
    if (record) {
      record.status = event.target.value;
      persist();
      showToast("Application status updated.");
    }
  }
});

async function initialize() {
  document.querySelector("#app").innerHTML = '<main class="server-loading"><span class="brand-mark">✳</span><h1>Connecting to SkillMatch…</h1><p>Loading your saved workspace.</p></main>';
  try {
    data = hydrateData(await fetchState());
  } catch (error) {
    document.querySelector("#app").innerHTML = `<main class="server-loading"><span class="brand-mark">!</span><h1>SkillMatch server unavailable</h1><p>${esc(error.message)} Start the backend, then try again.</p><button class="button button-primary" data-action="retry-server">Retry connection</button></main>`;
    return;
  }
  if (session) page = session.role === "admin" ? "admin" : "dashboard";
  render();
}
initialize();
