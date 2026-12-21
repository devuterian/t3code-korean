import {
  ASSISTANT_CITATION_MAX_ID_LENGTH,
  EnvironmentId,
  MessageId,
  ThreadId,
} from "@t3tools/contracts";
import {
  serializeAssistantCitation,
  withAssistantCitationComment,
} from "@t3tools/shared/assistantCitations";
import { createRef, useState } from "react";
import { expect, it } from "vite-plus/test";

import { page, userEvent } from "vite-plus/test/browser";

import {
  createCitationCommentInput,
  findAssistantCitationSourceAnchor,
} from "~/lib/assistantTextSelection";
import { act, render } from "../../test/render";
import {
  ComposerPromptEditorTiptap as ComposerPromptEditor,
  type ComposerPromptEditorHandle,
} from "./ComposerPromptEditorTiptap";

const citation = {
  version: 1 as const,
  environmentId: EnvironmentId.make("environment"),
  threadId: ThreadId.make("thread"),
  messageId: MessageId.make("source"),
  text: "hello",
  start: 0,
  end: 5,
  prefix: "",
  suffix: "",
};
const promptBefore = `See ${serializeAssistantCitation(citation)} `;

it("falls back to composer text when a code block cannot contain a citation", async () => {
  const editorRef = createRef<ComposerPromptEditorHandle>();
  const code = "```\ncode\n```";
  await using screen = await render(
    <Composer question={false} editorRef={editorRef} initialPrompt={code} />,
  );
  await act(async () => editorRef.current?.focusAt(0));
  expect(editorRef.current?.canInsertCitation()).toBe(false);
  await userEvent.keyboard("x");
  await expect
    .element(screen.container.querySelector<HTMLElement>("pre code"))
    .toHaveTextContent("xcode");
  expect(screen.container.querySelector("output")?.dataset.prompt).toBe("```\nxcode\n```");
});

it.each(["remove", "unmount"])(
  "releases pending citation input before subscription on %s",
  async (action) => {
    const editorRef = createRef<ComposerPromptEditorHandle>();
    await using screen = await render(<Composer question={false} editorRef={editorRef} />);
    const sourceAnchor = findAssistantCitationSourceAnchor(document, citation)!;
    sourceAnchor.commentInput = createCitationCommentInput("a");
    await act(async () => {
      editorRef.current?.requestCitationComment({
        previousValue: promptBefore,
        value: `${promptBefore}pending`,
        citationStart: "See ".length,
        sourceAnchor,
        insertedSpaces: { before: false, after: true },
      });
    });
    expect(sourceAnchor.commentInput.pending).toBe(true);
    await screen.rerender(
      action === "remove" ? <Composer question editorRef={editorRef} /> : <div />,
    );
    expect(sourceAnchor.commentInput.pending).toBe(false);
  },
);

function Composer({
  question,
  editorRef,
  initialPrompt = promptBefore,
  disabled = false,
  send = "clears",
}: {
  question: boolean;
  initialPrompt?: string;
  editorRef: React.RefObject<ComposerPromptEditorHandle | null>;
  disabled?: boolean;
  send?: "clears" | "blocked" | "refusedLater";
}) {
  const [prompt, setPrompt] = useState(initialPrompt);
  const [cursor, setCursor] = useState(0);
  const [answer, setAnswer] = useState("");
  const citeSelection = () => {
    const citationText = `${serializeAssistantCitation(citation)} `;
    const boundary = prompt.length > 0 && !/\s$/.test(prompt) ? " " : "";
    const nextValue = `${prompt}${boundary}${citationText}`;
    const sourceAnchor = findAssistantCitationSourceAnchor(document, citation);
    if (!sourceAnchor) throw new Error("Citation source did not resolve");
    editorRef.current?.requestCitationComment({
      previousValue: prompt,
      value: nextValue,
      citationStart: prompt.length + boundary.length,
      sourceAnchor,
      insertedSpaces: { before: boundary !== "", after: true },
    });
    setPrompt(nextValue);
    setCursor(nextValue.length);
  };
  return (
    <>
      <div data-assistant-citation-viewport="">
        <p
          data-assistant-citation-source={citation.messageId}
          data-assistant-citation-environment={citation.environmentId}
          data-assistant-citation-thread={citation.threadId}
        >
          hello world
        </p>
      </div>
      <button type="button" onClick={citeSelection}>
        Cite
      </button>
      <output data-prompt={prompt} data-answer={answer} />
      <ComposerPromptEditor
        editorRef={editorRef}
        value={question ? answer : prompt}
        cursor={question ? 0 : cursor}
        richTextEnabled
        contextRecords={new Map()}
        skills={[]}
        disabled={disabled}
        placeholder=""
        onChange={(next, nextCursor) => {
          if (question) {
            setAnswer(next);
          } else {
            setPrompt(next);
            setCursor(nextCursor);
          }
        }}
        onCitationDraftSave={(replacedValue, savedValue) => {
          if (replacedValue === prompt) setPrompt(savedValue);
        }}
        onCitationSubmitAndSend={() => {
          if (send === "blocked") return false;
          if (send === "clears") setPrompt("");
          return true;
        }}
        onPaste={() => {}}
      />
    </>
  );
}

it.each(["typed", "seeded"])(
  "keeps an unsaved %s citation comment when a question takes the composer",
  async (input) => {
    const editorRef = createRef<ComposerPromptEditorHandle>();
    await using screen = await render(<Composer question={false} editorRef={editorRef} />);
    const drafts = () => screen.container.querySelector("output")?.dataset;

    const sourceAnchor = findAssistantCitationSourceAnchor(document, citation);
    if (!sourceAnchor) throw new Error("Citation source did not resolve");
    if (input === "seeded") sourceAnchor.commentInput = createCitationCommentInput("check this");
    await act(async () =>
      editorRef.current?.requestCitationComment({
        previousValue: "See ",
        value: promptBefore,
        citationStart: "See ".length,
        sourceAnchor,
        insertedSpaces: { before: false, after: true },
      }),
    );
    const comment = page.getByLabelText("Comment on selected text");
    await expect.element(comment).toBeVisible();
    if (input === "typed") {
      await comment.click();
      await userEvent.keyboard("check this");
    }

    await screen.rerender(<Composer question editorRef={editorRef} />);
    expect(drafts()?.answer).toBe("");
    await screen.rerender(<Composer question={false} editorRef={editorRef} />);

    expect(drafts()?.prompt).toBe(
      `See ${serializeAssistantCitation(withAssistantCitationComment(citation, "check this"))} `,
    );
    await expect.element(page.getByLabelText("Edit citation comment")).toBeInTheDocument();
  },
);

it.each(["Escape", "Cancel"])(
  "confirms before discarding a seeded new citation with %s",
  async (action) => {
    const editorRef = createRef<ComposerPromptEditorHandle>();
    await using screen = await render(<Composer question={false} editorRef={editorRef} />);
    const sourceAnchor = findAssistantCitationSourceAnchor(document, citation)!;
    sourceAnchor.commentInput = createCitationCommentInput("unsaved comment");
    await act(async () =>
      editorRef.current?.requestCitationComment({
        previousValue: "See ",
        value: promptBefore,
        citationStart: "See ".length,
        sourceAnchor,
        insertedSpaces: { before: false, after: true },
      }),
    );
    await expect
      .element(page.getByLabelText("Comment on selected text"))
      .toHaveValue("unsaved comment");
    if (action === "Escape") await userEvent.keyboard("{Escape}");
    else await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect
      .element(page.getByLabelText("Comment on selected text"))
      .toHaveValue("unsaved comment");
    await page.getByRole("button", { name: "Discard", exact: true }).click();
    await expect.element(page.getByLabelText("Comment on selected text")).not.toBeInTheDocument();
    expect(screen.container.querySelector("output")?.dataset.prompt).toBe("See ");
    expect(sourceAnchor.commentInput.pending).toBe(false);
  },
);

it("releases input when an overlong message ID has no citation node", async () => {
  const editorRef = createRef<ComposerPromptEditorHandle>();
  await using _screen = await render(<Composer question={false} editorRef={editorRef} />);
  const sourceAnchor = findAssistantCitationSourceAnchor(document, citation)!;
  sourceAnchor.commentInput = createCitationCommentInput("a");
  const value = serializeAssistantCitation({
    ...citation,
    messageId: MessageId.make("m".repeat(ASSISTANT_CITATION_MAX_ID_LENGTH + 1)),
  });
  await _screen.rerender(
    <Composer question={false} editorRef={editorRef} initialPrompt={value} key="invalid" />,
  );
  await act(async () =>
    editorRef.current?.requestCitationComment({
      previousValue: "",
      value,
      citationStart: 0,
      sourceAnchor,
      insertedSpaces: { before: false, after: false },
    }),
  );
  expect(sourceAnchor.commentInput.pending).toBe(false);
});

it("clears the sent prompt when an empty citation comment sends it", async () => {
  const editorRef = createRef<ComposerPromptEditorHandle>();
  await using screen = await render(<Composer question={false} editorRef={editorRef} />);

  const sourceAnchor = findAssistantCitationSourceAnchor(document, citation);
  if (!sourceAnchor) throw new Error("Citation source did not resolve");
  await act(async () =>
    editorRef.current?.requestCitationComment({
      previousValue: "See ",
      value: promptBefore,
      citationStart: "See ".length,
      sourceAnchor,
      insertedSpaces: { before: false, after: true },
    }),
  );
  const comment = page.getByLabelText("Comment on selected text");
  await expect.element(comment).toHaveFocus();
  await userEvent.keyboard("{Control>}{Enter}{/Control}");

  await expect.element(comment).not.toBeInTheDocument();
  await expect.element(page.getByTestId("composer-editor")).toHaveFocus();
  await expect.element(screen.getByRole("status")).toHaveAttribute("data-prompt", "");
});

it("keeps the following word whole when typing after a citation saved mid-text", async () => {
  const editorRef = createRef<ComposerPromptEditorHandle>();
  const promptMidText = `See ${serializeAssistantCitation(citation)} world`;
  await using screen = await render(
    <Composer question={false} editorRef={editorRef} initialPrompt={promptMidText} />,
  );

  const sourceAnchor = findAssistantCitationSourceAnchor(document, citation);
  if (!sourceAnchor) throw new Error("Citation source did not resolve");
  await act(async () =>
    editorRef.current?.requestCitationComment({
      previousValue: "See world",
      value: promptMidText,
      citationStart: "See ".length,
      sourceAnchor,
      insertedSpaces: { before: false, after: true },
    }),
  );
  const comment = page.getByLabelText("Comment on selected text");
  await expect.element(comment).toHaveFocus();
  await userEvent.keyboard("note{Enter}");
  await expect.element(comment).not.toBeInTheDocument();
  await expect.element(page.getByTestId("composer-editor")).toHaveFocus();
  await userEvent.keyboard("x");

  await expect
    .element(screen.getByRole("status"))
    .toHaveAttribute(
      "data-prompt",
      `See ${serializeAssistantCitation(withAssistantCitationComment(citation, "note"))}x world`,
    );
});

it("keeps the citation comment open and draft intact when undoing past the comment's own edits", async () => {
  const editorRef = createRef<ComposerPromptEditorHandle>();
  await using screen = await render(
    <Composer question={false} editorRef={editorRef} initialPrompt="" />,
  );
  const expectedCitedPrompt = `my draft message ${serializeAssistantCitation(citation)} `;

  await userEvent.click(page.getByTestId("composer-editor"));
  await userEvent.keyboard("my draft message");
  await expect
    .element(screen.getByRole("status"))
    .toHaveAttribute("data-prompt", "my draft message");

  await userEvent.click(screen.getByRole("button", { name: "Cite" }));
  const comment = page.getByLabelText("Comment on selected text");
  await expect.element(comment).toHaveFocus();
  await expect
    .element(screen.getByRole("status"))
    .toHaveAttribute("data-prompt", expectedCitedPrompt);

  await userEvent.keyboard("ab");
  await expect.element(comment).toHaveValue("ab");

  await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
  await expect.element(comment).toHaveValue("");
  await expect.element(comment).toHaveFocus();

  // Undoing past the comment field's own history must not undo the unfocused composer.
  await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
  await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
  await expect.element(comment).toBeInTheDocument();
  await expect.element(comment).toHaveFocus();
  await expect
    .element(screen.getByRole("status"))
    .toHaveAttribute("data-prompt", expectedCitedPrompt);

  // Redo in the comment field still restores the undone comment text.
  await userEvent.keyboard("{ControlOrMeta>}{Shift>}z{/Shift}{/ControlOrMeta}");
  await expect.element(comment).toHaveValue("ab");
});
