import React, { useId, useRef, type ReactNode } from "react";
import InformationIcon from "@atlaskit/icon/core/status-information";
import ErrorIcon from "@atlaskit/icon/core/status-error";
import "./workspace.css";

type Content = { children: ReactNode };
export type Density = "comfortable" | "compact";

export function WorkspaceShell({ density, children }: Content & { density: Density }) {
  return <main className="docket" data-density={density}>{children}</main>;
}

export function AiBadge() {
  return <span className="docket-ai">AI</span>;
}

export function ItemList({ children, label }: Content & { label: string }) {
  return <ul aria-label={label} className="docket-list">{children}</ul>;
}

export function StatusNote({ title, children }: Content & { title: string }) {
  return (
    <div className="docket-note" role="status">
      <InformationIcon label="" />
      <div>
        <strong>{title}</strong>
        <p>{children}</p>
      </div>
    </div>
  );
}

export function AccessError({ onRetry }: { onRetry: () => void }) {
  return (
    <>
      <div className="docket-error" role="alert">
        <ErrorIcon label="" />
        <p>Docket is unavailable. Check your access and try again.</p>
      </div>
      <button type="button" onClick={onRetry}>Try again</button>
    </>
  );
}

type DialogProps = Content & { title: string; trigger: string };
type ConfirmAction = { confirm: string; onConfirm: () => void };

function Dialog({ title, trigger, children, action }: DialogProps & { action?: ConfirmAction }) {
  const heading = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={opener} type="button" aria-haspopup="dialog"
        onClick={() => dialog.current?.showModal()}>{trigger}</button>
      <dialog ref={dialog} aria-labelledby={heading} onClose={() => opener.current?.focus()}>
        <h2 id={heading}>{title}</h2>
        {children}
        <footer>
          <button type="button" onClick={() => dialog.current?.close()}>
            {action ? "Cancel" : "Close"}
          </button>
          {action && (
            <button className="docket-primary" type="button" onClick={() => {
              dialog.current?.close();
              action.onConfirm();
            }}>{action.confirm}</button>
          )}
        </footer>
      </dialog>
    </>
  );
}

export function DetailPanel({ title, children }: Content & { title: string }) {
  return <Dialog title={title} trigger={title}>{children}</Dialog>;
}

export function Confirmation({ confirm, onConfirm, ...props }: DialogProps & ConfirmAction) {
  return <Dialog {...props} action={{ confirm, onConfirm }} />;
}
