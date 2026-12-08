async function request(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: {
      Accept: "application/json",
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...options.headers,
    },
  });
  if (!response.ok) {
    let message = `Request failed (${response.status})`;
    try {
      const body = await response.json();
      message = body.error || message;
    } catch {
      // Use the HTTP status when the server response isn't JSON.
    }
    throw new Error(message);
  }
  if (response.status === 204) return null;
  return response.json();
}

export function fetchState() {
  return request("/api/state");
}

export function saveState(state, session) {
  return request("/api/state", {
    method: "PUT",
    headers: { "X-User-Role": session?.role || "" },
    body: JSON.stringify(state),
  });
}

export function createSession(credentials) {
  return request("/api/auth/login", {
    method: "POST",
    body: JSON.stringify(credentials),
  });
}

export function destroySession() {
  return request("/api/auth/logout", { method: "POST" });
}
