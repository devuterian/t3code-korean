import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts";
import {
  serializeAssistantCitation,
  withAssistantCitationComment,
} from "@t3tools/shared/assistantCitations";
import { createRef, useState } from "react";
import { expect, it, vi } from "vite-plus/test";

import { page, userEvent } from "vite-plus/test/browser";

import {
  createCitationCommentInput,
  findAssistantCitationSourceAnchor,
} from "~/lib/assistantTextSelection";
import { isMacPlatform } from "~/lib/utils";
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
  const [answer, setAnswer] = useState("");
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
      <output data-prompt={prompt} data-answer={answer} />
      <ComposerPromptEditor
        editorRef={editorRef}
        value={question ? answer : prompt}
        cursor={0}
        richTextEnabled
        contextRecords={new Map()}
        skills={[]}
        disabled={disabled}
        placeholder=""
        onChange={(next) => (question ? setAnswer(next) : setPrompt(next))}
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

it.each(["Escape", "Cancel"])("discards a seeded new citation with %s", async (action) => {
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
  await expect.element(page.getByLabelText("Comment on selected text")).not.toBeInTheDocument();
  expect(screen.container.querySelector("output")?.dataset.prompt).toBe("See ");
  expect(sourceAnchor.commentInput.pending).toBe(false);
});

it("releases input when a 513-character message ID has no citation node", async () => {
  const editorRef = createRef<ComposerPromptEditorHandle>();
  await using _screen = await render(<Composer question={false} editorRef={editorRef} />);
  const sourceAnchor = findAssistantCitationSourceAnchor(document, citation)!;
  sourceAnchor.commentInput = createCitationCommentInput("a");
  const value = serializeAssistantCitation({
    ...citation,
    messageId: MessageId.make("m".repeat(513)),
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

it.each(["blocked", "refusedLater"] as const)(
  "keeps the caret after the citation when save-and-send is %s",
  async (send) => {
    const editorRef = createRef<ComposerPromptEditorHandle>();
    await using screen = await render(
      <Composer question={false} editorRef={editorRef} send={send} />,
    );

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
    await userEvent.keyboard("x");

    await expect
      .element(screen.getByRole("status"))
      .toHaveAttribute("data-prompt", `See ${serializeAssistantCitation(citation)} x`);
  },
);

it("undoes the last comment change after saving the comment unchanged", async () => {
  const editorRef = createRef<ComposerPromptEditorHandle>();
  await using screen = await render(<Composer question={false} editorRef={editorRef} />);
  const comment = page.getByLabelText("Comment on selected text");
  const undo = isMacPlatform(navigator.platform) ? "{Meta>}z{/Meta}" : "{Control>}z{/Control}";

  await page.getByRole("button", { name: "Add comment to citation" }).click();
  await expect.element(comment).toHaveFocus();
  await userEvent.keyboard("check{Enter}");
  await expect.element(comment).not.toBeInTheDocument();
  await page.getByRole("button", { name: "Edit citation comment" }).click();
  await expect.element(comment).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await expect.element(comment).not.toBeInTheDocument();
  await userEvent.keyboard(undo);

  await expect.element(screen.getByRole("status")).toHaveAttribute("data-prompt", promptBefore);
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
  await userEvent.keyboard("x");

  await expect
    .element(screen.getByRole("status"))
    .toHaveAttribute(
      "data-prompt",
      `See ${serializeAssistantCitation(withAssistantCitationComment(citation, "note"))}x world`,
    );
});

it("keeps the citation when typing after its link opens the cited text", async () => {
  const editorRef = createRef<ComposerPromptEditorHandle>();
  await using screen = await render(<Composer question={false} editorRef={editorRef} />);

  await act(async () => editorRef.current?.focusAtEnd());
  const link = page.getByRole("link", { name: "View cited assistant text: hello" });
  await link.click();
  await userEvent.keyboard("x");

  await expect.element(link).toHaveFocus();
  expect(screen.container.querySelector("output")?.dataset.prompt).toBe(promptBefore);
  await vi.waitFor(() =>
    expect(screen.router?.state.location.pathname).toBe("/environment/thread"),
  );
});

it("cancels a new citation while dictation makes the composer read-only", async () => {
  const editorRef = createRef<ComposerPromptEditorHandle>();
  await using screen = await render(<Composer question={false} editorRef={editorRef} disabled />);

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
  await expect.element(page.getByLabelText("Comment on selected text")).toBeVisible();

  await page.getByRole("button", { name: "Cancel" }).click();

  await expect.element(page.getByLabelText("Comment on selected text")).not.toBeInTheDocument();
  expect(screen.container.querySelector("output")?.dataset.prompt).toBe("See ");
});
