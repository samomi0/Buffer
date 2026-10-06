import { useEffect, useRef, useState } from "react";
import type { QuickOpenItem } from "../../../modules/devlog/devlog.types";
import "./QuickOpenModal.css";

const COLOR_PALETTE = [
  "#2563eb", "#7c3aed", "#db2777", "#ea580c",
  "#0f766e", "#15803d", "#b45309", "#0369a1",
  "#6d28d9", "#be185d", "#0284c7", "#16a34a",
  "#d97706", "#dc2626", "#0891b2", "#7e22ce",
];

function randomColor(): string {
  return COLOR_PALETTE[Math.floor(Math.random() * COLOR_PALETTE.length)];
}

interface Props {
  /** 传入项目 = 编辑模式；null = 新建模式 */
  item: QuickOpenItem | null;
  onSave: (item: QuickOpenItem) => void;
  onDelete?: (id: string) => void;
  onClose: () => void;
}

export function QuickOpenModal({ item, onSave, onDelete, onClose }: Props) {
  const [name, setName] = useState(item?.name ?? "");
  const [dir, setDir] = useState(item?.dir ?? "");
  const [color, setColor] = useState(item?.color ?? randomColor());
  const [confirmDelete, setConfirmDelete] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const canSave = Boolean(name.trim() && dir.trim());

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!canSave) return;
    onSave({
      id: item?.id ?? crypto.randomUUID(),
      name: name.trim(),
      dir: dir.trim(),
      color,
    });
  }

  return (
    <div className="quickopen-modal-overlay" onClick={onClose}>
      <div className="quickopen-modal" onClick={(e) => e.stopPropagation()}>
        <div className="quickopen-modal-header">
          <span className="quickopen-modal-title">
            {item ? "编辑快速打开项目" : "新建快速打开项目"}
          </span>
          <button className="quickopen-modal-close" onClick={onClose} aria-label="关闭">
            ×
          </button>
        </div>
        <form onSubmit={handleSubmit}>
          <div className="quickopen-modal-body">
            <input
              ref={inputRef}
              className="quickopen-modal-input"
              placeholder="项目名称"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <div className="quickopen-modal-label">选择颜色</div>
            <div className="quickopen-modal-colors">
              {COLOR_PALETTE.map((c) => (
                <button
                  key={c}
                  type="button"
                  className={`quickopen-color-swatch ${color === c ? "selected" : ""}`}
                  style={{ background: c }}
                  onClick={() => setColor(c)}
                  aria-label={c}
                />
              ))}
              <div className="quickopen-color-custom-wrap">
                <input
                  type="color"
                  className="quickopen-color-custom"
                  value={color}
                  onChange={(e) => setColor(e.target.value)}
                  title="自定义颜色"
                />
                <span className="quickopen-color-custom-label">自定义</span>
              </div>
            </div>
            <div className="quickopen-modal-label">本地目录</div>
            <input
              className="quickopen-modal-input"
              type="text"
              value={dir}
              onChange={(e) => setDir(e.target.value)}
              placeholder="本地目录路径，如 D:\projects\myapp"
            />
            <p className="quickopen-modal-hint">
              点击条目将使用设置中配置的编辑器打开该目录。此项目仅保存在快速打开中，不会出现在开发手记。
            </p>
          </div>
          <div className="quickopen-modal-footer">
            {item && onDelete && (
              <div className="quickopen-modal-delete-area">
                {confirmDelete ? (
                  <>
                    <button
                      type="button"
                      className="quickopen-modal-btn quickopen-modal-btn--danger"
                      onClick={() => onDelete(item.id)}
                    >
                      确认删除
                    </button>
                    <button
                      type="button"
                      className="quickopen-modal-btn"
                      onClick={() => setConfirmDelete(false)}
                    >
                      取消
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="quickopen-modal-btn quickopen-modal-btn--danger-outline"
                    onClick={() => setConfirmDelete(true)}
                  >
                    删除
                  </button>
                )}
              </div>
            )}
            <div className="quickopen-modal-footer-right">
              <button type="button" className="quickopen-modal-btn" onClick={onClose}>
                取消
              </button>
              <button
                type="submit"
                className="quickopen-modal-btn quickopen-modal-btn--primary"
                disabled={!canSave}
              >
                {item ? "保存" : "添加"}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
