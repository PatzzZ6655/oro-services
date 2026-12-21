export class JobsClientError extends Error {
  notionUrl = "";
  quoteId = "";
  docId = "";
  docUrl = "";

  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

async function read<T>(response: Response, path: string): Promise<T> {
  const data = (await response.json().catch(() => null)) as { ok?: boolean; error?: string; message?: string; notionUrl?: string; quoteId?: string; docId?: string; docUrl?: string } | null;
  if (response.status === 401 && !path.endsWith("/login")) {
    throw new JobsClientError(401, "unauthorized", "Sign in again.");
  }
  if (!response.ok || !data || data.ok === false) {
    const error = new JobsClientError(response.status, data?.error ?? "upstream", data?.message ?? "The server did not reply. Try again.");
    if (typeof data?.notionUrl === "string" && data.notionUrl.startsWith("https://")) error.notionUrl = data.notionUrl;
    if (typeof data?.quoteId === "string") error.quoteId = data.quoteId;
    if (typeof data?.docId === "string") error.docId = data.docId;
    if (typeof data?.docUrl === "string" && data.docUrl.startsWith("https://")) error.docUrl = data.docUrl;
    throw error;
  }
  return data as T;
}

export async function getJobs<T>(path: string): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, { headers: { accept: "application/json" }, cache: "no-store" });
  } catch {
    throw new JobsClientError(0, "network", "The network failed. Try again.");
  }
  return read<T>(response, path);
}

export async function postJobs<T>(path: string, body: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify(body),
      cache: "no-store",
    });
  } catch {
    throw new JobsClientError(0, "network", "The network failed. Try again.");
  }
  return read<T>(response, path);
}

export async function postJobsForm<T>(path: string, form: FormData): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, { method: "POST", body: form, headers: { accept: "application/json" }, cache: "no-store" });
  } catch {
    throw new JobsClientError(0, "network", "The network failed. Try again.");
  }
  return read<T>(response, path);
}
