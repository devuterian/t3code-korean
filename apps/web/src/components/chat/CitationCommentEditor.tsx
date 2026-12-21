import { ASSISTANT_CITATION_MAX_COMMENT_LENGTH, type EnvironmentId } from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import {
  use,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type Ref,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";

import { useFormattingLocale } from "~/i18n/I18nProvider";
import type { AssistantCitationSourceAnchor } from "~/lib/assistantTextSelection";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { isMacPlatform } from "~/lib/utils";
import type { VoiceInputPersistentDraft } from "~/speech/useEnvironmentSpeechInput";
import {
  TextFieldDictationCover,
  TextFieldSpeechControls,
  useTextFieldSpeech,
} from "~/speech/useTextFieldSpeech";
import { textDirection } from "~/textDirection";

import { ComposerContextActionsContext } from "../composerContextActions";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { assistantCitationCommentChanged } from "./assistantCitationCommentDismissal";
import { ComposerDictationLevel } from "./ComposerSpeechButton";

/** Lets the popover settle the editor's draft when the popover itself is dismissed. */
export type AssistantCitationCommentEditorHandle = {
  /** False when nothing is being dictated; otherwise `settle` gets the comment once it is transcribed. */
  finish: (settle: (comment: string) => void) => boolean;
  /** Cancels any active dictation when the popover itself is dismissed via Escape. */
  cancelDictation: () => void;
  /** True when the comment has unsaved changes, after asking whether to discard them. */
  confirmDiscard: () => boolean;
};

export type AssistantCitationSpeechTarget = {
  readonly ownerKey: string;
  readonly label?: string | null | undefined;
  readonly persistentDraft?: VoiceInputPersistentDraft | undefined;
};

type CitationCommentEditorProps = {
  initialComment?: string;
  savedComment?: string | undefined;
  /** Input typed before the editor mounted, handed over until the textarea takes focus. */
  commentInput?: AssistantCitationSourceAnchor["commentInput"];
  label: string;
  description: string;
  submitLabel: string;
  /** Holds submission while the owner finishes the previous one. */
  submitDisabled?: boolean;
  inputRef?: RefObject<HTMLTextAreaElement | null>;
  /** Names the dictation target when the surrounding composer context has no environment. */
  speechEnvironmentId?: EnvironmentId | null;
  /** Separates this field's dictation state from other citation comments. */
  speechOwnerKey?: string;
  onSubmit: (comment: string) => boolean | void;
  onSubmitAndSend?: (comment: string) => boolean | void;
  onCancel: () => void;
  onDraftChange?: (comment: string) => void;
  onVoiceSetupOpenChange?: (open: boolean) => void;
  speechTarget?: AssistantCitationSpeechTarget | undefined;
  editorRef?: Ref<AssistantCitationCommentEditorHandle>;
};

type CitationCommentFieldsProps = Omit<CitationCommentEditorProps, "speechEnvironmentId"> & {
  environmentId: EnvironmentId;
};

/** The comment field shared by text and image citations. Enter submits; Escape cancels. */
export function CitationCommentEditor(props: CitationCommentEditorProps) {
  const { environmentId: contextEnvironmentId } = use(ComposerContextActionsContext);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const environmentId = contextEnvironmentId ?? props.speechEnvironmentId ?? primaryEnvironmentId;
  if (environmentId === null) return null;
  return <CitationCommentFields {...props} environmentId={environmentId} />;
}

function CitationCommentFields({
  environmentId,
  speechOwnerKey,
  initialComment = "",
  savedComment,
  commentInput,
  label,
  description,
  submitLabel,
  submitDisabled: busy = false,
  inputRef,
  speechTarget,
  onSubmit,
  onSubmitAndSend,
  onCancel,
  onDraftChange,
  onVoiceSetupOpenChange,
  editorRef,
}: CitationCommentFieldsProps) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const [comment, setComment] = useState(commentInput?.text ?? initialComment);
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);
  const keepEditingRef = useRef<HTMLButtonElement>(null);
  const localInputRef = useRef<HTMLTextAreaElement | null>(null);
  const textareaRef = inputRef ?? localInputRef;
  const mountedRef = useRef(true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks mount state so a queued dictation callback does not dispatch into an editor that already closed during a thread switch
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const { projectId } = use(ComposerContextActionsContext);
  const updateComment = (text: string) => {
    setComment(text);
    onDraftChange?.(text);
  };
  const receiveCommentInput = useEffectEvent((text: string) => {
    if (commentInput?.cancelled) onCancel();
    else updateComment(text);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- transfers input buffered while the citation popover was mounting into its editor
  useLayoutEffect(() => {
    return commentInput?.subscribe(receiveCommentInput);
  }, [commentInput]);
  const speech = useTextFieldSpeech({
    environmentId,
    projectId,
    ownerKey:
      speechTarget?.ownerKey ?? speechOwnerKey ?? JSON.stringify(["citation-comment", label]),
    label: speechTarget?.label,
    persistentDraft: speechTarget?.persistentDraft,
    text: comment,
    textareaRef,
    onTextChange: updateComment,
  });
  const setupOpen = speech.setup.open;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the citation popover open while the voice setup dialog owns focus
  useEffect(() => {
    onVoiceSetupOpenChange?.(setupOpen);
    return () => onVoiceSetupOpenChange?.(false);
  }, [onVoiceSetupOpenChange, setupOpen]);
  const confirmDiscard = () => {
    if (!assistantCitationCommentChanged(comment, savedComment)) return false;
    flushSync(() => setConfirmingDiscard(true));
    keepEditingRef.current?.focus();
    return true;
  };
  const discard = () => {
    speech.cancel();
    onCancel();
  };
  const cancel = () => {
    if (!confirmDiscard()) discard();
  };
  // The textarea keeps its caret and selection while blurred, so focusing it resumes exactly there.
  const keepEditing = () => {
    flushSync(() => setConfirmingDiscard(false));
    textareaRef.current?.focus();
  };
  useImperativeHandle(editorRef, () => ({
    finish: (settle) => {
      if (!speech.blocksSubmission || speech.preparing) return false;
      speech.submitAfterDictation((text) => {
        if (mountedRef.current) settle(text);
      });
      return true;
    },
    cancelDictation: () => speech.cancel(),
    confirmDiscard,
  }));
  const commentTooLong = comment.length > ASSISTANT_CITATION_MAX_COMMENT_LENGTH;
  const submitDisabled = busy || speech.preparing || (commentTooLong && !speech.blocksSubmission);
  const saveShortcut = "↵";
  const sendShortcut = isMacPlatform(navigator.platform) ? "⌘↵" : "Ctrl+↵";
  const canSend = onSubmitAndSend !== undefined && !commentTooLong;
  const submit = () => {
    if (busy) return;
    speech.submitAfterDictation((text) => {
      if (mountedRef.current && text.length <= ASSISTANT_CITATION_MAX_COMMENT_LENGTH) {
        onSubmit(text);
      }
    });
  };
  const submitAndSend = () => {
    if (busy) return;
    speech.submitAfterDictation((text) => {
      if (mountedRef.current && text.length <= ASSISTANT_CITATION_MAX_COMMENT_LENGTH) {
        (onSubmitAndSend ?? onSubmit)(text);
      }
    });
  };

  return (
    <div
      data-citation-comment-editor="true"
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === "Escape") {
          event.preventDefault();
          if (confirmingDiscard) keepEditing();
          else if (speech.state.phase !== "idle") speech.cancel();
          else cancel();
        }
      }}
    >
      <TextFieldDictationCover speech={speech} inset="flush">
        <textarea
          ref={textareaRef}
          readOnly={speech.freezesEditor}
          aria-label={label}
          aria-description={description}
          aria-invalid={commentTooLong || undefined}
          placeholder={gt`Add an optional comment...`}
          rows={2}
          dir={textDirection(comment)}
          className="field-sizing-content block max-h-40 min-h-16 w-full resize-none bg-transparent px-1 py-1.5 text-base outline-none placeholder:text-muted-foreground sm:text-sm"
          value={comment}
          // Only user input ends the question; dictation focuses the field programmatically when it lands.
          onChange={(event) => {
            setConfirmingDiscard(false);
            updateComment(event.currentTarget.value);
          }}
          onPointerDown={() => flushSync(() => setConfirmingDiscard(false))}
          // Late dictation refocuses the field; keep the question in control so Enter cannot save it.
          onFocus={() => {
            if (confirmingDiscard) keepEditingRef.current?.focus();
            else commentInput?.release();
          }}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              !event.shiftKey &&
              !event.altKey &&
              !event.nativeEvent.isComposing &&
              event.keyCode !== 229
            ) {
              event.preventDefault();
              if (event.metaKey || event.ctrlKey) {
                submitAndSend();
              } else {
                submit();
              }
            }
          }}
        />
      </TextFieldDictationCover>
      {commentTooLong ? (
        <p role="status" className="pt-1 text-xs text-destructive">
          <T>
            Comments can contain up to{" "}
            <Var>{ASSISTANT_CITATION_MAX_COMMENT_LENGTH.toLocaleString(locale)}</Var> characters.
          </T>
        </p>
      ) : null}
      <div className="mt-2 flex flex-wrap items-center justify-end gap-2">
        {confirmingDiscard ? (
          <p role="status" className="me-auto text-xs text-muted-foreground">
            <T>Discard your comment?</T>
          </p>
        ) : null}
        {speech.draftHadText &&
        (speech.state.phase === "recording" || speech.state.phase === "transcribing") ? (
          <ComposerDictationLevel
            ownerKey={speech.ownerKey}
            live={speech.state.phase === "recording"}
            size="compact"
          />
        ) : null}
        <TextFieldSpeechControls speech={speech} />
        {/* Wrap as a pair so the recording pill never pushes Save alone onto a new row under Cancel. */}
        {confirmingDiscard ? (
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="destructive-outline" size="xs" onClick={discard}>
              <T>Discard</T>
            </Button>
            <Button ref={keepEditingRef} size="xs" onClick={keepEditing}>
              <T>Keep editing</T>
            </Button>
          </div>
        ) : (
          <div className="flex items-center gap-1.5">
            <Button
              variant="ghost-muted"
              size="xs"
              // Escape cancels; keep Tab from the comment on Save so Enter cannot discard a new citation.
              tabIndex={-1}
              onPointerDown={(event) => event.preventDefault()}
              onClick={cancel}
            >
              <T>Cancel</T>
            </Button>
            <SharedTooltipTrigger
              disabled={commentTooLong || !editorRef}
              label={gt`Save to composer (${{ shortcut: saveShortcut }})`}
              render={
                <Button
                  size="xs"
                  disabled={submitDisabled}
                  onPointerDown={(event) => event.preventDefault()}
                  data-citation-save=""
                  onClick={submit}
                />
              }
            >
              {commentTooLong ? (
                gt`Shorten comment`
              ) : (
                <>
                  {submitLabel}
                  {canSend ? (
                    <span
                      aria-hidden="true"
                      className="hidden text-primary-foreground/70 sm:inline"
                    >
                      {saveShortcut}
                    </span>
                  ) : null}
                </>
              )}
            </SharedTooltipTrigger>
            {canSend ? (
              <SharedTooltipTrigger
                label={gt`Save and send (${{ shortcut: sendShortcut }})`}
                render={
                  <Button
                    variant="outline"
                    size="xs"
                    disabled={submitDisabled}
                    onPointerDown={(event) => event.preventDefault()}
                    onClick={submitAndSend}
                  />
                }
              >
                {gt({ context: "verb, saves the citation comment and sends the message" })`Send`}
                <span aria-hidden="true" className="hidden text-muted-foreground sm:inline">
                  {sendShortcut}
                </span>
              </SharedTooltipTrigger>
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
}
