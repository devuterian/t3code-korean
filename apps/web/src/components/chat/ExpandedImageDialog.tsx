import { memo, useEffect, useRef, useState, type ReactNode, type KeyboardEvent } from "react";
import { flushSync } from "react-dom";
import { useGT } from "gt-react";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  ImageIcon,
  MessageSquarePlusIcon,
  PencilIcon,
  SquareDashedMousePointerIcon,
  TextIcon,
  XIcon,
} from "lucide-react";
import {
  formatImagePoint,
  formatVideoTimestamp,
  imagePointCitationName,
  imageRegionCitationName,
  isImagePointRegion,
  videoFrameCitationName,
  type ImageRegion,
} from "@t3tools/client-runtime/image-region-citation";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";
import { Popover, PopoverPopup } from "../ui/popover";
import { stackedThreadToast, toastManager } from "../ui/toast";
import type { ExpandedImageItem, ExpandedImagePreview } from "./ExpandedImagePreview";
import { resolveExternalWebLinkHost } from "./externalLinkContextMenu";
import { useAssetUrlRefresh, useAssetUrlState } from "../../assets/assetUrls";
import { useComposerHandleContext } from "../../composerHandleContext";
import { OpenMediaLink } from "../media/OpenMediaLink";
import {
  MediaActions,
  useMediaActionUrl,
  type MediaActionSource,
  useMediaActions,
} from "../media/MediaActions";
import {
  readMediaImagePoint,
  readMediaImageRegion,
  readVideoFrame,
  type AttachPreviewFile,
} from "../media/mediaContent";
import { MediaVideoPlayer } from "../media/MediaVideoPlayer";
import { isContextMenuOpen } from "../../contextMenuFallback";
import {
  SnapShotAccessibilityData,
  SnapShotCopyButton,
  SnapShotContentsButton,
  snapShotAccessibilityDetails,
} from "./SnapShotAttachmentDetails";
import { CitationCommentEditor } from "./CitationCommentEditor";
import { ImageRegionCiteLayer } from "./ImageRegionCiteLayer";
import { ZoomableImage, type ZoomableImageHandle } from "./ZoomableImage";
import {
  type EditedImage,
  ImageAnnotationOverlay,
  type ImageAnnotationStatus,
} from "./ImageAnnotationOverlay";
import { composerFloatingLayerProps } from "./composerEventScope";
import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { expandedImageKey } from "./ExpandedImagePreview";
import { registerChatOverlay } from "./threadOverlayRetention";
import { mediaReferenceFileName } from "@t3tools/client-runtime/media-reference";
import { mediaMimeType, mediaMimeTypeFromExtension } from "@t3tools/shared/mediaPreview";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

interface ExpandedImageDialogProps {
  preview: ExpandedImagePreview;
  onClose: () => void;
  onAttachFile?: AttachPreviewFile | undefined;
}

function AttachPreviewFileButton(props: {
  readonly source: MediaActionSource;
  readonly disabled: boolean;
  readonly onAttach: AttachPreviewFile;
}) {
  const gt = useGT();
  const { readAttachmentFile, canReadMedia } = useMediaActions(props.source);
  const [attaching, setAttaching] = useState(false);
  const disabled = props.disabled || !canReadMedia || attaching;
  const label = gt`Add to chat`;
  return (
    <SharedTooltipTrigger
      render={
        <Button
          type="button"
          aria-label={label}
          aria-disabled={disabled}
          onClick={() => {
            if (disabled) return;
            setAttaching(true);
            void props.onAttach(readAttachmentFile).finally(() => setAttaching(false));
          }}
          size="icon-micro"
          variant="overlay"
        />
      }
      label={label}
    >
      <MessageSquarePlusIcon className="size-3" aria-hidden="true" />
    </SharedTooltipTrigger>
  );
}

const EXPANDED_MEDIA_STATE_CLASS_NAME =
  "flex aspect-auto h-48 min-h-0 w-[min(var(--media-width),32rem)] flex-col items-center justify-center gap-3 rounded-lg border border-border/70 bg-black p-6 text-center text-sm text-white shadow-2xl";

function ExpandedMediaFailure({ children }: { children: ReactNode }) {
  return (
    <div role="alert" className={EXPANDED_MEDIA_STATE_CLASS_NAME}>
      {children}
    </div>
  );
}

function itemMimeType(item: ExpandedImageItem): string | undefined {
  if (item.mimeType) return item.mimeType;
  const reference = item.actionsSource?.reference;
  const fileName = reference && mediaReferenceFileName(reference);
  if (fileName) {
    return mediaMimeTypeFromExtension(fileName.slice(fileName.lastIndexOf("."))) ?? undefined;
  }
  return mediaMimeType(item.src ?? "") ?? undefined;
}

function ExpandedVideo({ item }: { readonly item: ExpandedImageItem }) {
  const asset = item.actionsSource?.asset;
  const assetUrl = useAssetUrlState(asset?.environmentId ?? null, asset?.resource ?? null);
  const refreshAssetUrl = useAssetUrlRefresh(asset?.environmentId ?? null, asset?.resource ?? null);
  const src = asset
    ? assetUrl._tag === "Success"
      ? assetUrl.url + (item.srcFragment ?? "")
      : null
    : item.src;
  return (
    <MediaVideoPlayer
      src={src}
      label={item.name}
      sourceFailed={assetUrl._tag === "Failure"}
      originalUrl={item.originalUrl}
      preload="metadata"
      autoPlay={item.autoPlay ?? true}
      className="block max-h-[var(--media-height)] max-w-[var(--media-width)] text-center"
      videoClassName="aspect-auto max-h-[var(--media-height)] w-auto max-w-[var(--media-width)] rounded-lg border border-border/70 shadow-2xl"
      stateClassName={EXPANDED_MEDIA_STATE_CLASS_NAME}
      onRetry={asset ? refreshAssetUrl : undefined}
    />
  );
}

export const ExpandedImageDialog = memo(function ExpandedImageDialog({
  preview,
  onClose,
  onAttachFile,
}: ExpandedImageDialogProps) {
  const gt = useGT();
  const [imageOffset, setImageOffset] = useState(0);
  const [failedImageSrc, setFailedImageSrc] = useState<string | null>(null);
  const [accessibilityDetailsSrc, setAccessibilityDetailsSrc] = useState<string | null>(null);
  const zoomableImageRef = useRef<ZoomableImageHandle>(null);
  // Drawing happens in place over the current image, so the preview around it never moves.
  const [editing, setEditing] = useState(false);
  const [editStatus, setEditStatus] = useState<ImageAnnotationStatus>({
    dirty: false,
    saving: false,
  });
  // A saved edit replaces the draft's bytes; show them here without reopening the preview.
  const [editedImages, setEditedImages] = useState<Readonly<Record<number, EditedImage>>>({});
  const editButtonRef = useRef<HTMLButtonElement>(null);
  const view = useOwnerWindow();
  const [returnFocus] = useState(() => {
    const target = view.document.activeElement;
    if (!(target instanceof HTMLElement)) return { target: null, focusVisible: false };
    return { target, focusVisible: target?.matches(":focus-visible") ?? false };
  });
  // The host unmounts the dialog outright, so Base UI never runs finalFocus. Without
  // this, focus stays on the removed dialog, and the composer that owned the opener
  // reads that as a blur and rests. Preserve mouse focus when Escape closes it.
  const close = () => {
    flushSync(onClose);
    const { target, focusVisible } = returnFocus;
    if (target?.isConnected) target.focus({ preventScroll: true, focusVisible });
  };
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  // Only a press that starts and ends on the empty area closes; a drag across it does not.
  const emptyAreaPressRef = useRef(false);
  const imageCount = preview.images.length;
  const index =
    imageCount > 0 ? (((preview.index + imageOffset) % imageCount) + imageCount) % imageCount : 0;
  const previewItem = preview.images[index];
  const editedImage = editedImages[index];
  const item =
    previewItem && editedImage
      ? {
          ...previewItem,
          src: editedImage.src,
          name: editedImage.file.name,
          mimeType: editedImage.file.type,
          ...(previewItem.edit
            ? {
                edit: {
                  ...previewItem.edit,
                  file: editedImage.file,
                  name: editedImage.file.name,
                  mimeType: editedImage.file.type,
                },
              }
            : {}),
        }
      : previewItem;
  const source: MediaActionSource = item?.actionsSource ?? {
    kind: item?.type === "video" ? "video" : "image",
    name: item?.name ?? gt`Media`,
    src: item?.src ?? null,
  };
  const openFile = source.onOpenFile;
  const actionsSource: MediaActionSource = openFile
    ? {
        ...source,
        onOpenFile: () => {
          openFile();
          close();
        },
      }
    : source;
  const actionUrl = useMediaActionUrl(source);
  const accessibilityDetails = item?.source ? snapShotAccessibilityDetails(item.source) : undefined;
  const showingAccessibilityDetails =
    Boolean(accessibilityDetails) && accessibilityDetailsSrc === item?.src;

  const exitEdit = () => {
    // Commit the exit before focusing so the hidden header and its draw button show again.
    flushSync(() => {
      setEditing(false);
      setEditStatus({ dirty: false, saving: false });
    });
    editButtonRef.current?.focus({ preventScroll: true });
  };
  const cancelEdit = () => {
    if (!editStatus.saving) exitEdit();
  };

  // Citing sends a crop of the image to the composer, so it needs a composer and loaded pixels.
  const composerRef = useComposerHandleContext();
  const [citeMode, setCiteMode] = useState(preview.citeFrame !== undefined);
  const [pendingRegion, setPendingRegion] = useState<ImageRegion | null>(null);
  const [citedRegionsBySrc, setCitedRegionsBySrc] = useState<
    ReadonlyMap<string, ReadonlyArray<ImageRegion>>
  >(() => new Map());
  const [citing, setCiting] = useState(false);
  const pendingRegionRef = useRef<HTMLDivElement>(null);
  const commentInputRef = useRef<HTMLTextAreaElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  // A video is cited through a still of the paused frame; the player stays mounted behind it.
  const [frame, setFrame] = useState<{ readonly src: string; readonly seconds: number } | null>(
    preview.citeFrame ?? null,
  );
  const [capturingFrame, setCapturingFrame] = useState(false);
  // Navigation bumps this, so a capture still pending for the previous item is dropped.
  const frameCaptureRef = useRef(0);
  const isVideo = item?.type === "video";
  const citableSrc =
    composerRef === null || item === undefined
      ? null
      : isVideo
        ? (frame?.src ?? null)
        : item.src !== null && failedImageSrc !== item.src && !showingAccessibilityDetails
          ? item.src
          : null;
  const citeAvailable = isVideo ? composerRef !== null : citableSrc !== null;
  const selecting = citeMode && citableSrc !== null && !editing;
  const stopCiting = () => {
    setCiteMode(false);
    setFrame(null);
    setPendingRegion(null);
  };
  const citeVideoFrame = async () => {
    const video = popupRef.current?.querySelector("video");
    if (!video || capturingFrame) return;
    video.pause();
    const seconds = video.currentTime;
    const capture = ++frameCaptureRef.current;
    const captureFrame = async () => {
      try {
        const still = await readVideoFrame(actionUrl, seconds, video);
        if (capture !== frameCaptureRef.current) return;
        setFrame({ src: still, seconds });
        setCiteMode(true);
      } catch (error) {
        if (capture !== frameCaptureRef.current) return;
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Could not capture the frame`,
            description: error instanceof Error ? error.message : gt`The video could not be read.`,
          }),
        );
      }
    };
    setCapturingFrame(true);
    await captureFrame().finally(() => {
      if (capture === frameCaptureRef.current) setCapturingFrame(false);
    });
  };
  const toggleCiteMode = () => {
    if (selecting) {
      stopCiting();
    } else if (isVideo) {
      void citeVideoFrame();
    } else {
      setCiteMode(true);
      setPendingRegion(null);
    }
  };
  const citeRegion = async (region: ImageRegion, comment: string) => {
    if (!item || citableSrc === null || citing) return;
    const composer = composerRef?.current;
    if (!composer) {
      toastManager.add(
        stackedThreadToast({
          type: "warning",
          title: gt`No composer to cite into`,
          description: gt`Open a thread, then cite the region again.`,
        }),
      );
      return;
    }
    const src = citableSrc;
    // A clicked point is sent on the whole image with a pin, and its position leads the comment.
    const point = isImagePointRegion(region);
    const name = point
      ? imagePointCitationName(item.name)
      : frame
        ? videoFrameCitationName(item.name, frame.seconds)
        : imageRegionCitationName(item.name);
    const citedComment = point
      ? `[${formatImagePoint(region)}]${comment.trim() ? ` ${comment}` : ""}`
      : comment;
    // The crop's outline matches the one the user drew.
    const outlineColor = pendingRegionRef.current
      ? getComputedStyle(pendingRegionRef.current).borderTopColor
      : "";
    const attachRegion = async () => {
      const crop = async () => {
        const imageSrc = frame ? frame.src : await actionUrl();
        return point
          ? readMediaImagePoint(imageSrc, region, { name, markerColor: outlineColor })
          : readMediaImageRegion(imageSrc, region, { name, outlineColor });
      };
      if (!(await composer.citeImageRegion(crop, citedComment))) {
        toastManager.add(
          stackedThreadToast({
            type: "warning",
            title: gt`The composer can't take this region right now`,
            description: gt`Finish any pending approval or question, or wait for the connection, then cite again.`,
          }),
        );
        return;
      }
      setCitedRegionsBySrc((current) =>
        new Map(current).set(src, [...(current.get(src) ?? []), region]),
      );
      setPendingRegion((current) => (current === region ? null : current));
    };
    setCiting(true);
    await attachRegion()
      .catch((error: unknown) => {
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Could not cite the region`,
            description: error instanceof Error ? error.message : gt`The image could not be read.`,
          }),
        );
      })
      .finally(() => setCiting(false));
  };

  const navigateImage = (direction: -1 | 1) => {
    if (editing) {
      if (editStatus.dirty) return;
      exitEdit();
    }
    frameCaptureRef.current += 1;
    setImageOffset((current) => current + direction);
    setPendingRegion(null);
    setFrame(null);
    setCapturingFrame(false);
  };

  // Closing the comment box removes the focused field, dropping focus to the page. The dialog
  // keeps its keys (C, arrows) without focusing the media, whose tooltip shows the file path.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- moves DOM focus back to the dialog after the comment field unmounts.
  useEffect(() => {
    if (pendingRegion === null && view.document.activeElement === view.document.body) {
      popupRef.current?.focus({ preventScroll: true });
    }
  }, [pendingRegion, view]);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || isContextMenuOpen() || event.target instanceof HTMLVideoElement)
      return;
    if (
      citeAvailable &&
      !editing &&
      event.key.toLowerCase() === "c" &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.repeat
    ) {
      event.preventDefault();
      event.stopPropagation();
      toggleCiteMode();
      return;
    }
    if (!editing && zoomableImageRef.current?.pan(event.key)) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (imageCount <= 1) return;
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      event.stopPropagation();
      navigateImage(-1);
      return;
    }
    if (event.key !== "ArrowRight") return;
    event.preventDefault();
    event.stopPropagation();
    navigateImage(1);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window Escape listener held while the dialog is open.
  useEffect(() => {
    const onEscape = (event: globalThis.KeyboardEvent) => {
      // While drawing, the dialog's own close handler cancels the drawing.
      if (editing || event.key !== "Escape" || event.isComposing || isContextMenuOpen()) return;
      if (event.target instanceof Element && event.target.closest("[data-citation-comment-editor]"))
        return;
      event.preventDefault();
      event.stopPropagation();
      // Each Escape backs out one step: the pending region, then region selection (and a video's
      // still frame), then the dialog.
      if (selecting && pendingRegion) {
        setPendingRegion(null);
      } else if (selecting) {
        setCiteMode(false);
        setFrame(null);
      } else {
        close();
      }
    };
    view.addEventListener("keydown", onEscape, { capture: true });
    return () => view.removeEventListener("keydown", onEscape, { capture: true });
  }, [close, editing, pendingRegion, selecting, view]);
  if (!item) return null;
  const editTarget = editing && !isVideo ? item.edit : undefined;
  const citeOverlay =
    selecting && citableSrc !== null ? (
      <ImageRegionCiteLayer
        cited={citedRegionsBySrc.get(citableSrc) ?? []}
        pending={pendingRegion}
        pendingRef={pendingRegionRef}
        onSelect={setPendingRegion}
      />
    ) : undefined;
  const imageUnavailable = item.src === null || failedImageSrc === item.src;
  const openOriginalLink =
    item.originalUrl && resolveExternalWebLinkHost(item.originalUrl) !== null ? (
      <OpenMediaLink originalUrl={item.originalUrl} />
    ) : null;
  const contentsLabel = showingAccessibilityDetails
    ? gt`Show screenshot`
    : accessibilityDetails?.format === "json"
      ? gt`Show accessibility JSON`
      : gt`Show extracted text`;

  return (
    <Dialog
      open
      onOpenChange={(open, eventDetails) => {
        if (open) return;
        // Escape belongs to an open context menu first.
        if (eventDetails.reason === "escape-key" && isContextMenuOpen()) {
          eventDetails.cancel();
          return;
        }
        // While drawing, Escape cancels the drawing and nothing else closes the preview.
        if (editing) {
          eventDetails.cancel();
          if (eventDetails.reason === "escape-key") cancelEdit();
          return;
        }
        close();
      }}
    >
      <DialogPopup
        {...composerFloatingLayerProps}
        ref={popupRef}
        variant="media"
        mediaControlsPlacement="inside"
        showCloseButton={false}
        bottomStickOnMobile={false}
        className="row-start-1 h-full max-h-[92vh] w-[92vw] max-w-[92vw] items-center justify-center overflow-visible [--media-width:92vw] [--media-height:min(calc((100vh-var(--native-titlebar-height,0px))*0.86),calc(100vh-var(--native-titlebar-height,0px)-160px))] sm:[--media-width:calc(92vw-96px)]"
        onKeyDown={onKeyDown}
        initialFocus={closeButtonRef}
        finalFocus={() => returnFocus.target}
        onPointerDown={(event) => {
          emptyAreaPressRef.current = event.target === event.currentTarget;
        }}
        // A press released on the image still clicks the popup, their common ancestor.
        onPointerUp={(event) => {
          if (event.target !== event.currentTarget) emptyAreaPressRef.current = false;
        }}
        onClick={(event) => {
          if (emptyAreaPressRef.current && event.target === event.currentTarget && !editing)
            close();
          emptyAreaPressRef.current = false;
        }}
      >
        <DialogTitle className="sr-only">
          {isVideo ? gt`Expanded video preview` : gt`Expanded image preview`}
        </DialogTitle>
        {editing && (
          <div className="absolute end-0 top-0 z-20">
            <Button
              type="button"
              size="icon"
              variant="media-close"
              onClick={cancelEdit}
              aria-label={gt`Cancel drawing`}
            >
              <XIcon aria-hidden="true" />
            </Button>
          </div>
        )}
        {imageCount > 1 && (
          <Button
            type="button"
            size="icon"
            variant="media-navigation"
            className="left-0 top-auto bottom-0 translate-y-0 sm:top-1/2 sm:bottom-auto sm:-translate-y-1/2"
            aria-label={gt`Previous media`}
            disabled={editing && editStatus.dirty}
            onClick={() => navigateImage(-1)}
          >
            <ChevronLeftIcon className="size-5" />
          </Button>
        )}
        <MediaActions source={actionsSource} showTooltip={false}>
          <div className="relative isolate z-10 flex max-h-full max-w-[var(--media-width)] flex-col items-center">
            <div
              className={cn(
                "mb-2 flex w-full min-w-[min(14rem,var(--media-width))] items-center gap-2 contain-inline-size",
                editing && "invisible",
              )}
            >
              <span
                className="me-auto truncate text-sm font-medium text-white/90"
                aria-live="polite"
                aria-atomic="true"
              >
                {frame
                  ? gt`${{ name: item.name }} at ${{ time: formatVideoTimestamp(frame.seconds) }}`
                  : item.name}
                {imageCount > 1 ? ` (${index + 1}/${imageCount})` : ""}
              </span>
              {accessibilityDetails && item.source ? (
                <SharedTooltipTrigger
                  render={
                    <Button
                      aria-label={contentsLabel}
                      aria-pressed={showingAccessibilityDetails}
                      onClick={() =>
                        setAccessibilityDetailsSrc(showingAccessibilityDetails ? null : item.src)
                      }
                      size="icon-micro"
                      variant="overlay"
                    />
                  }
                  label={contentsLabel}
                >
                  {showingAccessibilityDetails ? (
                    <ImageIcon className="size-3" aria-hidden="true" />
                  ) : (
                    <TextIcon className="size-3" aria-hidden="true" />
                  )}
                </SharedTooltipTrigger>
              ) : item.source ? (
                <SnapShotContentsButton source={item.source} side="top" />
              ) : null}
              {onAttachFile ? (
                <AttachPreviewFileButton
                  source={actionsSource}
                  disabled={
                    (item.src === null && actionsSource.asset === undefined) ||
                    (!isVideo && failedImageSrc === item.src)
                  }
                  onAttach={onAttachFile}
                />
              ) : null}
              {item.onCopySnapshot && (
                <div className="-my-1.5">
                  <SnapShotCopyButton onCopy={item.onCopySnapshot} />
                </div>
              )}
              {citeAvailable ? (
                <SharedTooltipTrigger
                  render={
                    <Button
                      aria-pressed={selecting}
                      aria-keyshortcuts="C"
                      data-pressed={selecting ? "" : undefined}
                      disabled={capturingFrame || editing}
                      onClick={toggleCiteMode}
                      size="micro"
                      variant="overlay"
                    />
                  }
                  label={
                    selecting
                      ? isVideo
                        ? gt`Back to the video (C)`
                        : gt`Stop selecting (C)`
                      : isVideo
                        ? gt`Pause and cite a region of this frame (C)`
                        : gt`Drag a region or click a point to cite (C)`
                  }
                >
                  <SquareDashedMousePointerIcon aria-hidden="true" />
                  {capturingFrame
                    ? gt`Capturing…`
                    : gt({ context: "verb, button that quotes the selected region" })`Cite`}
                </SharedTooltipTrigger>
              ) : null}
              {item.edit && !isVideo ? (
                <SharedTooltipTrigger
                  render={
                    <Button
                      ref={editButtonRef}
                      aria-label={gt`Draw on image`}
                      disabled={showingAccessibilityDetails || imageUnavailable}
                      onClick={() => {
                        stopCiting();
                        setEditing(true);
                      }}
                      size="icon"
                      variant="media-close"
                    />
                  }
                  label={gt`Draw on image`}
                >
                  <PencilIcon aria-hidden="true" />
                </SharedTooltipTrigger>
              ) : null}
              <Button
                type="button"
                ref={closeButtonRef}
                size="icon"
                variant="media-close"
                onClick={close}
                aria-label={isVideo ? gt`Close video preview` : gt`Close image preview`}
              >
                <XIcon aria-hidden="true" />
              </Button>
            </div>
            {item.type === "video" ? (
              <>
                {/* Hidden, not unmounted, so leaving the still returns to the paused position. */}
                <div hidden={frame !== null}>
                  <ExpandedVideo key={index} item={item} />
                </div>
                {frame ? (
                  <ZoomableImage
                    ref={zoomableImageRef}
                    key={frame.src}
                    src={frame.src}
                    name={gt`${{ name: item.name }} at ${{ time: formatVideoTimestamp(frame.seconds) }}`}
                    onError={() => setFailedImageSrc(frame.src)}
                    selecting={selecting}
                    selectionOverlay={citeOverlay}
                  />
                ) : null}
              </>
            ) : showingAccessibilityDetails ? (
              accessibilityDetails ? (
                <SnapShotAccessibilityData
                  details={accessibilityDetails}
                  className="h-[min(var(--media-height),40rem)] w-[min(var(--media-width),42rem)] transition-opacity duration-140 ease-out starting:opacity-0 rounded-lg border border-border/70 bg-background p-4 text-xs leading-5 shadow-2xl motion-reduce:transition-none"
                />
              ) : null
            ) : item.src === null || failedImageSrc === item.src ? (
              <ExpandedMediaFailure>
                <p>
                  {openOriginalLink
                    ? gt`This image could not be loaded.`
                    : gt`Image unavailable. The file may have been moved or deleted.`}
                </p>
                {openOriginalLink}
              </ExpandedMediaFailure>
            ) : (
              <ZoomableImage
                ref={zoomableImageRef}
                key={`${index}:${item.src}`}
                src={item.src}
                name={item.name}
                mimeType={itemMimeType(item)}
                selecting={selecting}
                selectionOverlay={citeOverlay}
                onError={() => {
                  setFailedImageSrc(item.src);
                  setEditing(false);
                  setEditStatus({ dirty: false, saving: false });
                }}
                overlay={
                  editTarget ? (
                    <ImageAnnotationOverlay
                      target={editTarget}
                      onStatusChange={setEditStatus}
                      onSaved={(edited) => {
                        setEditedImages((current) => ({ ...current, [index]: edited }));
                        exitEdit();
                      }}
                      onExit={exitEdit}
                    />
                  ) : undefined
                }
              />
            )}
            <Popover
              open={selecting && pendingRegion !== null}
              onOpenChange={(open) => {
                if (!open) setPendingRegion(null);
              }}
            >
              <PopoverPopup
                {...composerFloatingLayerProps}
                anchor={pendingRegionRef}
                side="bottom"
                align="start"
                width="md"
                padding="compact"
                aria-label={gt`Comment on selected region`}
                initialFocus={() => {
                  commentInputRef.current?.focus({ preventScroll: true });
                  return false;
                }}
                finalFocus={false}
              >
                {pendingRegion ? (
                  <CitationCommentEditor
                    key={`${pendingRegion.x}:${pendingRegion.y}:${pendingRegion.width}:${pendingRegion.height}`}
                    label={gt`Comment on selected region`}
                    description={gt`Enter to cite the region with this comment; Shift+Enter for a new line.`}
                    submitLabel={
                      citing
                        ? gt`Citing…`
                        : gt({ context: "verb, button that quotes the selected region" })`Cite`
                    }
                    submitDisabled={citing}
                    inputRef={commentInputRef}
                    onSubmit={(comment) => void citeRegion(pendingRegion, comment)}
                    onCancel={() => setPendingRegion(null)}
                  />
                ) : null}
              </PopoverPopup>
            </Popover>
          </div>
        </MediaActions>
        {imageCount > 1 && (
          <Button
            type="button"
            size="icon"
            variant="media-navigation"
            className="right-0 top-auto bottom-0 translate-y-0 sm:top-1/2 sm:bottom-auto sm:-translate-y-1/2"
            aria-label={gt`Next media`}
            disabled={editing && editStatus.dirty}
            onClick={() => navigateImage(1)}
          >
            <ChevronRightIcon className="size-5" />
          </Button>
        )}
      </DialogPopup>
    </Dialog>
  );
});

// Keep preview state outside ChatView to isolate dialog renders.
type ExpandedImagePreviewState = {
  readonly threadKey: string;
  readonly preview: ExpandedImagePreview;
  readonly fromTimeline: boolean;
} | null;

const expandedImagePreviewAtom = Atom.make<ExpandedImagePreviewState>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("chat:expanded-image-preview"),
);

function ownedSrc(state: ExpandedImagePreviewState): string | null {
  const item = state?.preview.images[state.preview.index];
  return item?.ownsSrc === true ? item.src : null;
}

// The preview owns a blob URL made for it, so whatever replaces it releases that URL.
function setExpandedImagePreview(next: ExpandedImagePreviewState): void {
  const previous = ownedSrc(appAtomRegistry.get(expandedImagePreviewAtom));
  appAtomRegistry.set(expandedImagePreviewAtom, next);
  if (previous !== null && previous !== ownedSrc(next)) URL.revokeObjectURL(previous);
}

export function openExpandedImagePreview(
  threadKey: string,
  preview: ExpandedImagePreview,
  fromTimeline = false,
): void {
  setExpandedImagePreview({ threadKey, preview, fromTimeline });
}

function closeExpandedImagePreview(): void {
  setExpandedImagePreview(null);
}

// Leaving the thread's route (or the chat view) drops its preview.
registerChatOverlay((shown) => {
  const current = appAtomRegistry.get(expandedImagePreviewAtom);
  if (current !== null && !shown(current.threadKey)) closeExpandedImagePreview();
});

export function ExpandedImageDialogHost({
  threadKey,
  onAttachFile,
}: {
  readonly threadKey: string;
  readonly onAttachFile?: AttachPreviewFile | undefined;
}) {
  const state = useAtomValue(expandedImagePreviewAtom);
  if (state?.threadKey !== threadKey) return null;
  const { preview, fromTimeline } = state;
  return (
    <ExpandedImageDialog
      key={expandedImageKey(preview)}
      preview={preview}
      onClose={closeExpandedImagePreview}
      onAttachFile={fromTimeline ? onAttachFile : undefined}
    />
  );
}
