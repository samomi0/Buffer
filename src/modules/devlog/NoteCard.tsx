import { useState, type CSSProperties } from "react";
import type { DevlogNote, DevlogTag } from "./devlog.types";

interface Props {
  note: DevlogNote;
  tags: DevlogTag[];
  onClick: () => void;
  onArchive: () => void;
  onDelete: () => void;
  onTogglePinned?: () => void;
  /** 看板模式：按下卡片后由看板自行判定拖拽（整卡可拖） */
  onDragPointerDown?: (e: React.PointerEvent<HTMLDivElement>) => void;
  /** 拖动中的视觉状态 */
  dragging?: boolean;
}

export function extractPreviewText(content: object, maxChars = 130): string {
  function walk(node: { content?: unknown[]; text?: string }): string {
    if (node.text) return node.text;
    if (!node.content) return "";
    return node.content.map((c) => walk(c as typeof node)).join(" ");
  }
  return walk(content as { content?: unknown[] }).trim().replace(/\s+/g, " ").slice(0, maxChars);
}

export function CardTags({ tags }: { tags: DevlogTag[] }) {
  return (
    <div className="devlog-card-tags">
      {tags.map((tag) => (
        <span
          key={tag.id}
          className="devlog-tag-capsule"
          style={{ "--tag-color": tag.color } as CSSProperties}
          title={tag.name}
        >
          {tag.name}
        </span>
      ))}
    </div>
  );
}

export function NoteCard({ note, tags, onClick, onArchive, onDelete, onTogglePinned, onDragPointerDown, dragging }: Props) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const noteTags = tags.filter((t) => note.tags.includes(t.id));
  const preview = extractPreviewText(note.content);

  function handleDelete(e: React.MouseEvent) {
    e.stopPropagation();
    if (confirmDelete) { onDelete(); } else { setConfirmDelete(true); }
  }
  function handleCancelDelete(e: React.MouseEvent) { e.stopPropagation(); setConfirmDelete(false); }
  function handleArchive(e: React.MouseEvent) { e.stopPropagation(); onArchive(); }

  return (
    <div
      className={`${dragging ? "devlog-card is-dragging" : "devlog-card"}${note.pinned ? " is-pinned" : ""}`}
      onPointerDown={onDragPointerDown}
      onClick={onClick}
      tabIndex={0}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onClick();
        }
      }}
    >
      <div className="devlog-card-title">{note.title}</div>
      {preview && <div className="devlog-card-preview">{preview}</div>}
      <div className="devlog-card-footer">
        <CardTags tags={noteTags} />
        <div className="devlog-card-actions">
          {onTogglePinned && !note.archived && (
            <button
              className={`devlog-card-btn devlog-card-pin-btn${note.pinned ? " active" : ""}`}
              title={note.pinned ? "取消置顶" : "置顶"}
              aria-pressed={note.pinned}
              onClick={(e) => { e.stopPropagation(); onTogglePinned(); }}
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill={note.pinned ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M6 3v18l6-4 6 4V3z" />
              </svg>
            </button>
          )}
          <button
            className="devlog-card-btn"
            title={note.archived ? "取消归档" : "归档"}
            onClick={handleArchive}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <polyline points="21 8 21 21 3 21 3 8" />
              <rect x="1" y="3" width="22" height="5" />
              <line x1="10" y1="12" x2="14" y2="12" />
            </svg>
          </button>
          {confirmDelete ? (
            <>
              <button className="devlog-card-btn devlog-card-btn--confirm-danger" onClick={handleDelete}>确认</button>
              <button className="devlog-card-btn" onClick={handleCancelDelete} aria-label="取消删除">
                <svg width="14" height="14" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                  <path d="m6 6 12 12M18 6 6 18" />
                </svg>
              </button>
            </>
          ) : (
            <button className="devlog-card-btn devlog-card-btn--danger" title="删除" onClick={handleDelete}>
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <polyline points="3 6 5 6 21 6" />
                <path d="M19 6l-1 14H6L5 6" />
                <path d="M10 11v6M14 11v6" />
                <path d="M9 6V4h6v2" />
              </svg>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
