import { useEffect, useRef, useState } from "react";
import { EntryIcon, tagStyle } from "./VaultVisuals";
import type { VaultEntry } from "./vault.types";

interface Props {
  entries: VaultEntry[];
  selected: string | null;
  searchQuery: string;
  terms: string[];
  onFilterTag: (tag: string) => void;
  onSearchChange: (q: string) => void;
  onSelect: (id: string) => void;
  onNew: () => void;
  onImport: () => void;
  onChangePassword: () => void;
  onLock: () => void;
  onRecordUsage?: (id: string) => void;
  saving?: boolean;
}

const TYPE_LABEL: Record<string, string> = {
  server: "服务器",
  password: "密码",
  custom: "自定义",
};

function cardFields(entry: VaultEntry, terms: string[]) {
  if (entry.type === "custom") {
    const fields = entry.fields ?? [];
    const pinned = fields.filter((f) => f.keyField);
    if (!terms.length) return pinned.length ? pinned : fields;
    const matches = fields.filter((field) => terms.some((term) =>
      field.key.toLowerCase().includes(term) || (!field.secret && field.value.toLowerCase().includes(term))
    ));
    return [...new Set([...matches, ...(pinned.length ? pinned : fields)])];
  }
  const fields: { key: string; value?: string; secret?: boolean }[] = entry.type === "server"
    ? [{ key: "IP", value: entry.ip }, { key: "目录", value: entry.dir }]
    : [
        { key: "账号", value: entry.account },
        { key: "地址", value: entry.url },
        { key: "密码", value: entry.password, secret: true },
      ];
  return fields.flatMap(({ key, value, secret }) =>
    value ? [{ key, value, secret }] : []
  );
}

export function EntryList({
  entries,
  selected,
  searchQuery,
  terms,
  onFilterTag,
  onSearchChange,
  onSelect,
  onNew,
  onImport,
  onChangePassword,
  onLock,
  onRecordUsage,
  saving,
}: Props) {
  const [toast, setToast] = useState<{ message: string; id: number } | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const copyId = useRef(0);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 1500);
    return () => window.clearTimeout(timer);
  }, [toast]);

  async function handleCopy(entryId: string, value: string, label: string) {
    const id = ++copyId.current;
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      if (id === copyId.current) setToast({ message: "复制失败，请重试", id });
      return;
    }
    if (id === copyId.current) setToast({ message: `已复制${label}`, id });
    onRecordUsage?.(entryId);
  }

  return (
    <div className="vault-list-panel">
      <div className="vault-list-header">
        <div className="vault-search-wrap">
          <svg className="vault-search-ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <circle cx="11" cy="11" r="8" /><path d="m21 21-4.35-4.35" />
          </svg>
          <input
            className="vault-search-input"
            ref={searchRef}
            aria-label="搜索密库"
            placeholder="搜索名称、账号或字段，空格组合关键词，# 筛选标签"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
          />
          {searchQuery && (
            <button
              className="vault-search-clear"
              aria-label="清空搜索"
              onClick={() => {
                onSearchChange("");
                searchRef.current?.focus();
              }}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
                <path d="m6 6 12 12M18 6 6 18" />
              </svg>
            </button>
          )}
        </div>
        <button className="vault-new-btn" onClick={onNew} title="新增条目">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
            <path d="M12 5v14M5 12h14" />
          </svg>
        </button>
        <button className="vault-import-btn" onClick={onImport} title="CSV 导入">
          CSV
        </button>
        <button className="vault-action-btn" onClick={onChangePassword} title="修改主密码">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="M12 20h9" />
            <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
          </svg>
        </button>
        <button className="vault-action-btn" onClick={onLock} title="锁定密库">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <rect x="3" y="11" width="18" height="11" rx="2" />
            <path d="M7 11V7a5 5 0 0 1 10 0v4" />
          </svg>
        </button>
        {saving && <span className="vault-saving">保存中…</span>}
      </div>

      <div className="vault-entry-list">
        {entries.length === 0 && (
          <div className="vault-list-empty">
            {searchQuery ? "无匹配结果" : "暂无条目，点击 + 新增"}
          </div>
        )}
        <div className="vault-entry-grid">
          {entries.map((entry) => {
            const fields = cardFields(entry, terms);
            const hint = entry.type === "server" ? entry.ip : entry.type === "password" ? entry.account : null;
            return (
              <article
                key={entry.id}
                className={`vault-entry-card ${selected === entry.id ? "active" : ""}`}
                data-entry-type={entry.type}
              >
                <button className="vault-card-heading" title={entry.name} onClick={() => onSelect(entry.id)}>
                  <span className="vault-card-icon"><EntryIcon type={entry.type} /></span>
                  <span className="vault-card-summary">
                    <span className="vault-entry-name">{entry.name}</span>
                    <span className="vault-card-type">{TYPE_LABEL[entry.type]}{hint && ` · ${hint}`}</span>
                  </span>
                </button>

                {entry.tags.length > 0 && (
                  <div className="vault-card-tags">
                    {entry.tags.slice(0, 3).map((tag) => (
                      <button
                        key={tag}
                        className="vault-entry-tag"
                        style={tagStyle(tag)}
                        title={`筛选标签：${tag}`}
                        onClick={() => onFilterTag(tag)}
                      >
                        {tag}
                      </button>
                    ))}
                    {entry.tags.length > 3 && <span>+{entry.tags.length - 3}</span>}
                  </div>
                )}

                {fields.length > 0 && (
                  <div className="vault-card-capsules">
                    {fields.slice(0, 4).map((field, index) => (
                      <button
                        key={index}
                        className="vault-capsule"
                        title={field.secret ? `复制${field.key}` : `复制${field.key} · ${field.value}`}
                        aria-label={`复制${field.key}`}
                        disabled={!field.value}
                        onClick={() => handleCopy(entry.id, field.value, field.key)}
                        onContextMenu={(event) => {
                          event.preventDefault();
                          if (field.value) handleCopy(entry.id, field.value, field.key);
                        }}
                      >
                        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden>
                          <rect x="8" y="8" width="13" height="13" rx="3" />
                          <path d="M15 5a2 2 0 0 0-2-2H6a3 3 0 0 0-3 3v7a2 2 0 0 0 2 2" />
                        </svg>
                        <span>{field.key}</span>
                      </button>
                    ))}
                    {fields.length > 4 && (
                      <button className="vault-card-more" onClick={() => onSelect(entry.id)}>
                        +{fields.length - 4} 项
                      </button>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      </div>
      {toast && (
        <div className="vault-copy-toast" key={toast.id} role="status">{toast.message}</div>
      )}
    </div>
  );
}
