export type ManifestDraftState = {
  draft: string;
  raw: string;
  sha256: string;
  pending: boolean;
  generation: number;
};

export function textareaDisplay(raw: string): string {
  return raw.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

export function emptyManifestDraft(generation = 0): ManifestDraftState {
  return { draft: "", raw: "", sha256: "", pending: false, generation };
}

export function clearManifestDraft(current: ManifestDraftState): ManifestDraftState {
  return emptyManifestDraft(current.generation + 1);
}

export function loadManifestBytes(raw: string, sha256: string, generation: number): ManifestDraftState {
  return {
    draft: textareaDisplay(raw),
    raw,
    sha256,
    pending: false,
    generation,
  };
}

export function editManifestDraft(current: ManifestDraftState, nextDraft: string): ManifestDraftState {
  if (nextDraft === current.draft) return current;
  return {
    draft: nextDraft,
    raw: current.raw,
    sha256: "",
    pending: true,
    generation: current.generation + 1,
  };
}

export function bytesForHash(state: ManifestDraftState): string {
  if (state.draft === textareaDisplay(state.raw)) return state.raw;
  return state.draft;
}

export function applyManifestHash(input: {
  current: ManifestDraftState;
  generation: number;
  raw: string;
  sha256: string;
}): ManifestDraftState {
  if (input.generation !== input.current.generation) return input.current;
  return {
    draft: input.current.draft,
    raw: input.raw,
    sha256: input.sha256,
    pending: false,
    generation: input.current.generation,
  };
}

export function manifestActionReady(state: ManifestDraftState): boolean {
  return !state.pending && Boolean(state.raw) && Boolean(state.sha256);
}
