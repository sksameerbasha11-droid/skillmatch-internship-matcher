# SkillMatch

SkillMatch is a small full-stack internship matcher. The browser UI is served by a Java HTTP API, and student profiles, results, questions, internships, saves, and applications are persisted in SQLite.

## Requirements

- JDK 18 or newer
- Maven 3.8 or newer

## Run locally

From the project root:

```powershell
mvn clean compile exec:java
```

Open [http://localhost:8080](http://localhost:8080). Maven downloads the SQLite JDBC and Jackson libraries on the first run. The server creates `data/skillmatch.db` automatically.

[Live working site](https://independent-skill-bridge-launch.base44.app)

## Demo access

- Use any credentials to sign in as a student.
- Choose **Sign in as demo admin** to open the admin workspace.
- Sign out from the profile control in the sidebar.

## Backend

- `GET /api/state` loads the app data.
- `PUT /api/state` saves app data to SQLite.
- `POST /api/auth/login` starts a demo session.
- `POST /api/auth/logout` ends the demo session.

SQLite stores a complete state snapshot and normalized tables for internships, students, test results, saved internships, applications, and questions.

## Project structure

- `index.html`, `app.js`, and `styles.css` are the browser frontend.
- `api.js` is the frontend-to-backend request layer; `auth.js` isolates demo sign-in.
- `src/main/java/com/skillmatch/SkillMatchServer.java` hosts the API and frontend.
- `seed-state.json` initializes the database on first launch; `data/skillmatch.db` is the SQLite database.

Demo authentication is intentionally not production security. Add real user accounts, secure sessions, and server-side authorization before deploying publicly.
