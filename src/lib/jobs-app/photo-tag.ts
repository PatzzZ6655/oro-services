export type PhotoTag = "before" | "after";

/** `?tag=before` or `?tag=after`. Anything else is left untagged. */
export function photoTag(value: string | null | undefined): PhotoTag | "" {
  const next = (value ?? "").trim().toLowerCase();
  return next === "before" || next === "after" ? next : "";
}

export function photosHref(jobId = "", tag: PhotoTag | "" = ""): string {
  const params = new URLSearchParams();
  const id = jobId.replace(/-/g, "").trim();
  if (id) params.set("job", id);
  if (tag) params.set("tag", tag);
  const query = params.toString();
  return query ? `/jobs/photos?${query}` : "/jobs/photos";
}

export function photoModeStep(mode: PhotoTag): "level" | "places" {
  return mode === "after" ? "places" : "level";
}
