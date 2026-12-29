import type { CSSProperties } from "react";
import type { EntryType } from "./vault.types";

const tagColors = ["#3478df", "#0d9488", "#9260d8", "#da7725", "#ce5284", "#568832"];

export function tagStyle(tag: string): CSSProperties {
  let hash = 0;
  for (const char of tag) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return { "--tag-color": tagColors[hash % tagColors.length] } as CSSProperties;
}

export function EntryIcon({ type }: { type: EntryType | null }) {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {type === null ? (
        <path d="M4 4h6v6H4zm10 0h6v6h-6zM4 14h6v6H4zm10 0h6v6h-6z" />
      ) : type === "server" ? (
        <>
          <rect x="3" y="4" width="18" height="6" rx="2" />
          <rect x="3" y="14" width="18" height="6" rx="2" />
          <path d="M7 7h1m-1 10h1" />
        </>
      ) : type === "password" ? (
        <>
          <rect x="4" y="10" width="16" height="11" rx="3" />
          <path d="M8 10V7a4 4 0 0 1 8 0v3m-4 5v2" />
        </>
      ) : (
        <path d="M4 4h6v6H4zm10 0h6v6h-6zM4 14h6v6H4zm13 0v6m-3-3h6" />
      )}
    </svg>
  );
}
