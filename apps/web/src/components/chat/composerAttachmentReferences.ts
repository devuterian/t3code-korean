import {
  composerTargetKey,
  type ComposerThreadTarget,
  useComposerDraftStore,
} from "../../composerDraftStore";
import {
  type ComposerContextReference,
  ensureInlineContextReferences,
  stripInlineContextReferences,
} from "@t3tools/client-runtime/composer-editor/inline-context-references";

export function insertAttachmentReferencesForDraft(input: {
  target: ComposerThreadTarget;
  liveAttachmentTargetKey: string;
  references: ReadonlyArray<ComposerContextReference>;
  insertReferences: () => boolean;
}): boolean {
  if (composerTargetKey(input.target) !== input.liveAttachmentTargetKey) {
    // The shared editor now belongs to another draft or question.
    const store = useComposerDraftStore.getState();
    const prompt = store.getComposerDraft(input.target)?.prompt ?? "";
    store.setPrompt(input.target, ensureInlineContextReferences(prompt, input.references));
    return true;
  }
  return input.insertReferences();
}

/** A cited region's comment is words beside its chip, so the prompt must have gained some. */
export function citationCommentLanded(
  promptBefore: string,
  promptAfter: string,
  comment: string,
): boolean {
  const words = (prompt: string) => stripInlineContextReferences(prompt).replace(/\s+/g, "").length;
  return comment.trim().length === 0 || words(promptAfter) > words(promptBefore);
}
