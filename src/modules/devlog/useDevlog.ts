import { invoke } from "@tauri-apps/api/core";
import type { DevlogNote, DevlogTag, QuickOpenItem, QuickOpenStore } from "./devlog.types";

export async function loadAllNotes(dataDir: string): Promise<DevlogNote[]> {
  const raw: string = await invoke("list_devlog_notes", { dataDir });
  return JSON.parse(raw) as DevlogNote[];
}

export async function loadTags(dataDir: string): Promise<DevlogTag[]> {
  const raw: string = await invoke("read_devlog_tags", { dataDir });
  const tags = JSON.parse(raw) as DevlogTag[];
  if (!Array.isArray(tags)) return [];
  // 兼容旧数据：未写入 quickOpen 字段的标签按是否存在关联目录自动迁移
  return tags.map((tag) => ({ ...tag, quickOpen: tag.quickOpen ?? Boolean(tag.dir) }));
}

/* ── 快速打开项目（独立存储，不出现在开发手记） ─────────────────── */

export async function loadQuickOpenStore(dataDir: string): Promise<QuickOpenStore> {
  const raw: string = await invoke("read_quick_open", { dataDir });
  const parsed = JSON.parse(raw) as unknown;
  // 兼容旧格式：文件内容曾经就是 QuickOpenItem[]
  if (Array.isArray(parsed)) {
    return { version: 1, items: parsed as QuickOpenItem[], stats: {} };
  }
  const store = (parsed ?? {}) as Partial<QuickOpenStore>;
  return {
    version: typeof store.version === "number" ? store.version : 1,
    items: Array.isArray(store.items) ? store.items : [],
    stats: store.stats && typeof store.stats === "object" ? store.stats : {},
  };
}

export async function saveQuickOpenStore(dataDir: string, store: QuickOpenStore): Promise<void> {
  await invoke("write_quick_open", {
    dataDir,
    json: JSON.stringify(store, null, 2),
  });
}

export async function saveNote(dataDir: string, note: DevlogNote): Promise<void> {
  await invoke("write_devlog_note", {
    dataDir,
    id: note.id,
    json: JSON.stringify(note),
  });
}

export async function deleteNote(dataDir: string, id: string): Promise<void> {
  await invoke("delete_devlog_note", { dataDir, id });
}

export async function saveTags(dataDir: string, tags: DevlogTag[]): Promise<void> {
  await invoke("write_devlog_tags", {
    dataDir,
    json: JSON.stringify(tags),
  });
}

/* ── 图片存储 ─────────────────────────────────────────────────── */

/** 将 base64 图片保存为文件，返回相对路径（如 "images/abc-123.png"） */
export async function saveDevlogImage(
  dataDir: string,
  noteId: string,
  dataUrl: string,
): Promise<string> {
  return await invoke<string>("write_devlog_image", { dataDir, noteId, dataUrl });
}

/** 根据相对路径读取图片，返回完整 data URL */
export async function loadDevlogImage(
  dataDir: string,
  imagePath: string,
): Promise<string> {
  return await invoke<string>("read_devlog_image", { dataDir, imagePath });
}

/** 删除笔记关联的所有图片 */
export async function deleteNoteImages(dataDir: string, noteId: string): Promise<void> {
  await invoke("delete_devlog_note_images", { dataDir, noteId });
}
