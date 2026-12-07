import { createSession, destroySession } from "./api.js";

const SESSION_KEY = "skillmatch.session";

export function getSession() {
  try {
    return JSON.parse(localStorage.getItem(SESSION_KEY));
  } catch {
    return null;
  }
}

export async function signIn({ name = "", email = "", role }) {
  const session = await createSession({ name, email, role });
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  return session;
}

export async function signOut() {
  try {
    await destroySession();
  } finally {
    localStorage.removeItem(SESSION_KEY);
  }
}
