import { DOMSerializer } from "@tiptap/pm/model";
import type { Fragment, Node as PMNode, Slice } from "@tiptap/pm/model";

const LIST_TYPES = new Set(["bulletList", "orderedList", "taskList"]);

function isListNode(node: PMNode): boolean {
  return LIST_TYPES.has(node.type.name);
}

/** Text of a textblock, keeping hard breaks as newlines. */
function inlineText(node: PMNode): string {
  return node.textBetween(0, node.content.size, "", (leaf) =>
    leaf.type.name === "hardBreak" ? "\n" : "",
  );
}

function listItemLines(item: PMNode, indent: string, marker: string): string[] {
  const lines: string[] = [];
  const continuation = indent + " ".repeat(marker.length);
  let first = true;

  item.forEach((child) => {
    const prefix = first && !isListNode(child) ? indent + marker : continuation;
    lines.push(...blockLines(child, prefix));
    first = false;
  });

  return lines.length > 0 ? lines : [`${indent}${marker}`.trimEnd()];
}

function blockLines(node: PMNode, indent = ""): string[] {
  const name = node.type.name;

  if (isListNode(node)) {
    const start = name === "orderedList" ? Number(node.attrs.start ?? 1) : 1;
    const lines: string[] = [];
    let index = 0;

    node.forEach((item) => {
      let marker: string;
      if (name === "orderedList") marker = `${start + index}. `;
      else if (name === "taskList") marker = item.attrs.checked ? "- [x] " : "- [ ] ";
      else marker = "- ";
      lines.push(...listItemLines(item, indent, marker));
      index += 1;
    });

    return lines;
  }

  if (name === "codeBlock") {
    return node.textContent.split("\n").map((line) => indent + line);
  }

  if (name === "blockquote") {
    const lines: string[] = [];
    node.forEach((child, _offset, index) => {
      if (index > 0) lines.push(`${indent}>`);
      lines.push(...blockLines(child, `${indent}> `));
    });
    return lines;
  }

  if (node.isTextblock) return [indent + inlineText(node)];

  if (name === "horizontalRule") return [`${indent}---`];
  if (name === "image") return [`${indent}${(node.attrs.alt as string) || ""}`];

  const lines: string[] = [];
  node.forEach((child) => lines.push(...blockLines(child, indent)));
  return lines;
}

/**
 * Plain-text flavor of the clipboard. ProseMirror's default separates every
 * textblock with a blank line, which puts an empty line between each list item.
 */
export function serializeClipboardText(slice: Slice): string {
  const blocks: string[] = [];
  slice.content.forEach((node) => blocks.push(blockLines(node).join("\n")));
  return blocks.join("\n\n").replace(/^\n+|\n+$/g, "");
}

function flattenListParagraphs(root: ParentNode): void {
  root.querySelectorAll("li, li > div").forEach((container) => {
    // Word processors add paragraph spacing inside list items, turning each
    // item into an apparent blank line. Keep item content inline instead.
    let previousWasParagraph = false;

    Array.from(container.childNodes).forEach((child) => {
      if (child.nodeType === 1 && (child as Element).tagName === "P") {
        const paragraph = child as HTMLElement;
        if (previousWasParagraph) {
          paragraph.before(paragraph.ownerDocument.createElement("br"));
        }

        const fragment = paragraph.ownerDocument.createDocumentFragment();
        while (paragraph.firstChild) fragment.appendChild(paragraph.firstChild);
        paragraph.replaceWith(fragment);
        previousWasParagraph = true;
      } else if (child.nodeType === 1) {
        previousWasParagraph = false;
      }
    });
  });
}

export function createClipboardSerializer(): DOMSerializer {
  return {
    serializeFragment(
      fragment: Fragment,
      options?: { document?: Document },
      target?: HTMLElement | DocumentFragment,
    ): DocumentFragment | HTMLElement {
      const schema = fragment.firstChild?.type.schema;
      const doc = options?.document ?? target?.ownerDocument ?? document;
      if (!schema) return doc.createDocumentFragment();

      const dom = DOMSerializer.fromSchema(schema).serializeFragment(
        fragment,
        { ...options, document: doc },
        target,
      );
      flattenListParagraphs(dom as ParentNode);
      return dom;
    },
  } as unknown as DOMSerializer;
}
