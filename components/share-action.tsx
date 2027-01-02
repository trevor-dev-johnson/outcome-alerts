"use client";

import { useEffect, useId, useRef, useState } from "react";
import { ChevronDown, Copy, Download, Share2, X } from "lucide-react";
import { publicMarketLink, socialShareLinks, suggestedPost, type ShareCard } from "@/lib/share-card";
import { renderSharePng, type ShareFormat } from "@/lib/share-renderer";
import type { MarketHistory } from "@/lib/market-history-data";
import { track } from "@/lib/analytics/browser";
import type { ShareMethod } from "@/lib/analytics/events";

type FeedbackArea = "image" | "link" | "post";

export function ShareAction({ card, history, label = "Share" }: { card: ShareCard; history?: MarketHistory; label?: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const actionVersion = useRef(0);
  const id = useId();
  const [request, setRequest] = useState<ShareCard>();
  const [format, setFormat] = useState<ShareFormat>("square");
  const [historyResult, setHistoryResult] = useState<{ card: ShareCard; data?: MarketHistory }>();
  const [preview, setPreview] = useState<{ card: ShareCard; format: ShareFormat; url: string; blob: Blob }>();
  const [feedback, setFeedback] = useState<{ area: FeedbackArea; text: string }>();
  const [failed, setFailed] = useState(false);
  const active = preview?.card === request && preview?.format === format ? preview : undefined;

  useEffect(() => {
    if (!request) return;
    const abort = new AbortController();
    async function load(card: ShareCard) {
      let data = history;
      if (!data && card.identity && card.observedAt && card.kind !== "triggered") {
        const query = new URLSearchParams({ identity: card.identity, at: card.observedAt });
        try {
          const result = await fetch(`/api/share-history/${encodeURIComponent(card.marketId)}?${query}`, { signal: abort.signal });
          if (result.ok) data = (await result.json()) ?? undefined;
        } catch { /* A card can be shared without a chart. */ }
      }
      if (!abort.signal.aborted) setHistoryResult({ card, data });
    }
    void load(request);
    return () => abort.abort();
  }, [request, history]);

  useEffect(() => {
    if (!request || historyResult?.card !== request) return;
    let cancelled = false;
    let url: string | undefined;
    renderSharePng(request, format, historyResult.data).then(blob => {
      if (cancelled) return;
      url = URL.createObjectURL(blob);
      setPreview({ card: request, format, url, blob });
    }).catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; if (url) URL.revokeObjectURL(url); };
  }, [request, historyResult, format]);

  useEffect(() => {
    if (!feedback) return;
    const timer = window.setTimeout(() => setFeedback(undefined), 5000);
    return () => window.clearTimeout(timer);
  }, [feedback]);

  function clearFeedback() {
    actionVersion.current++;
    setFeedback(undefined);
  }

  async function runAction(
    method: ShareMethod,
    area: FeedbackArea,
    action: () => Promise<void>,
    success: string,
    failure: string,
  ) {
    track("share_action_selected", method);
    clearFeedback();
    const version = actionVersion.current;
    let message = success;
    try {
      await action();
    } catch (error) {
      if (area === "image" && error instanceof DOMException && error.name === "AbortError" && !success) return;
      message = failure;
    }
    if (message && version === actionVersion.current) setFeedback({ area, text: message });
  }

  function copyImage() {
    if (!active) return;
    void runAction("copy_image", "image", () => {
      if (typeof ClipboardItem !== "function" || !navigator.clipboard?.write ||
          ClipboardItem.supports?.("image/png") === false) {
        throw new Error("PNG clipboard write unavailable");
      }
      return navigator.clipboard.write([new ClipboardItem({ "image/png": active.blob })]);
    }, "Image copied", "Couldn’t copy the image. Use Download PNG.");
  }

  const post = request ? suggestedPost(request) : "";
  const socialLinks = request ? socialShareLinks(request.marketId) : undefined;
  const fileName = request ? `oddsup-${request.marketId}-${format}.png` : "";
  const shareFile = active ? new File([active.blob], fileName, { type: "image/png" }) : undefined;
  const canShareFile = shareFile && typeof navigator !== "undefined" && typeof navigator.share === "function"
    && navigator.canShare?.({ files: [shareFile] });
  const feedbackFor = (area: FeedbackArea) => feedback?.area === area ? feedback.text : undefined;

  return <div className="share-action">
    <button className="market-alert-button" type="button" ref={trigger} aria-label={`${label} · ${card.question}`}
      aria-haspopup="dialog" title={label} onClick={() => {
        clearFeedback();
        setFailed(false);
        setRequest({ ...card });
        dialog.current?.showModal();
        if (dialog.current?.open) track("share_dialog_opened");
        closeButton.current?.focus();
      }}>
      <Share2 size={16} aria-hidden="true" />
    </button>
    <dialog ref={dialog} className="share-dialog" aria-labelledby={`${id}-title`} onClose={() => {
      clearFeedback();
      setRequest(undefined);
      setPreview(undefined);
      trigger.current?.focus();
    }}>
      <header className="share-dialog-header">
        <h2 id={`${id}-title`}>Share graphic</h2>
        <button ref={closeButton} type="button" className="btn btn-quiet share-close" aria-label="Close share dialog"
          onClick={() => dialog.current?.close()}><X size={20} aria-hidden="true" /></button>
      </header>
      {request && <div className="share-dialog-body">
        <div className="share-stage">
          {active ? (
            // The preview uses the exported PNG directly.
            // eslint-disable-next-line @next/next/no-img-element
            <img src={active.url} alt={post} className="share-preview" data-format={format} />
          ) : <p role="status">{failed ? "Couldn’t create the image. Try reopening the dialog." : "Preparing preview…"}</p>}
        </div>
        <div className="share-controls">
          <fieldset className="share-format-field">
            <legend>Format</legend>
            <div className="segmented share-segments">
              {(["square", "landscape"] as const).map(value => <label key={value}>
                <input type="radio" name={`${id}-format`} checked={format === value} onChange={() => {
                  clearFeedback();
                  setFailed(false);
                  setFormat(value);
                }} />
                <span>{value === "square" ? "Square" : "Landscape"}</span>
              </label>)}
            </div>
          </fieldset>

          <div>
            <div className="share-image-actions">
              <button type="button" className="btn btn-primary" disabled={!active} onClick={copyImage}>
                <Copy size={16} aria-hidden="true" /> Copy image
              </button>
              {active
                ? <a className="btn btn-quiet" href={active.url} download={fileName} onClick={() => track("share_action_selected", "download_png")}><Download size={16} aria-hidden="true" /> Download PNG</a>
                : <button type="button" className="btn btn-quiet" disabled><Download size={16} aria-hidden="true" /> Download PNG</button>}
            </div>
            <div className="share-feedback" role="status">{feedbackFor("image")}</div>
          </div>

          <div>
            <div className="share-quiet-actions">
              {canShareFile && <button type="button" className="btn btn-quiet" onClick={() => void runAction(
                "native_file", "image", () => navigator.share({ files: [shareFile], text: post }),
                "", "Couldn’t share the image. Use Download PNG.",
              )}>Share file</button>}
              <button type="button" className="btn btn-quiet" onClick={() => void runAction(
                "copy_link", "link", () => navigator.clipboard.writeText(publicMarketLink(request.marketId)),
                "Link copied", "Couldn’t copy the link.",
              )}>Copy link</button>
            </div>
            <div className="share-feedback" role="status">{feedbackFor("link")}</div>
          </div>

          {socialLinks && <div className="share-quiet-actions" aria-label="Share public market link" role="group">
            <a className="btn btn-quiet" href={socialLinks.x} target="_blank" rel="noopener noreferrer" onClick={() => track("share_action_selected", "x")}>Share on X</a>
            <a className="btn btn-quiet" href={socialLinks.telegram} target="_blank" rel="noopener noreferrer" onClick={() => track("share_action_selected", "telegram")}>Share on Telegram</a>
          </div>}
          <details className="share-post">
            <summary>Suggested post <ChevronDown size={16} aria-hidden="true" /></summary>
            <textarea aria-label="Suggested post" readOnly value={post} rows={3} />
            <button type="button" className="btn btn-quiet" onClick={() => void runAction(
              "copy_post", "post", () => navigator.clipboard.writeText(post),
              "Post copied", "Couldn’t copy the post. Select the text to copy it.",
            )}>Copy suggested post</button>
            <div className="share-feedback" role="status">{feedbackFor("post")}</div>
          </details>
        </div>
      </div>}
    </dialog>
  </div>;
}
