import {
  BaseFormatConverter,
  type CardElement,
  type Content,
  getNodeChildren,
  getNodeValue,
  isBlockquoteNode,
  isCodeNode,
  isLinkNode,
  isListNode,
  isTextNode,
  link,
  paragraph,
  type Root,
  root,
  text,
} from 'chat';
import type { SentChannel } from './types.js';

// SMS shows no formatting, so a reply written in Markdown is sent as plain text, with a link shown as `label (url)`. WhatsApp shows *bold*,
// _italic_, ~strikethrough~ and ```monospace```, so Markdown for those is turned into WhatsApp's marks. Text that arrives from a contact is
// not Markdown: a * or an _ typed in a text stays what the person typed, and only a bare address becomes a link.

const URL_PATTERN = /https?:\/\/[^\s<>"')\]]+/g;

function splitLinks(block: string): Content[] {
  const children: Content[] = [];
  let last = 0;
  for (const match of block.matchAll(URL_PATTERN)) {
    if (match.index > last) children.push(text(block.slice(last, match.index)));
    children.push(link(match[0], [text(match[0])]));
    last = match.index + match[0].length;
  }
  if (last < block.length) children.push(text(block.slice(last)));
  return children;
}

export class SentFormatConverter extends BaseFormatConverter {
  constructor(private readonly channel: SentChannel) {
    super();
  }

  toAst(platformText: string): Root {
    // Blocks are runs of lines between blank lines. A line walk is linear, where a pattern for runs of line breaks is not.
    const blocks: string[][] = [[]];
    for (const line of platformText.split('\n')) {
      if (line.trim() === '') {
        if (blocks.at(-1)?.length) blocks.push([]);
      } else blocks.at(-1)?.push(line);
    }
    return root(blocks.filter((lines) => lines.length > 0).map((lines) => paragraph(splitLinks(lines.join('\n')))));
  }

  fromAst(ast: Root): string {
    return ast.children
      .map((node) => this.nodeToText(node as Content))
      .filter((block) => block !== '')
      .join('\n\n')
      .trim();
  }

  private inner(node: Content, inLink: boolean): string {
    return getNodeChildren(node)
      .map((child) => this.nodeToText(child, inLink))
      .join('');
  }

  private nodeToText(node: Content, inLink = false): string {
    if (isTextNode(node)) return getNodeValue(node);
    if (isCodeNode(node)) return this.channel === 'whatsapp' ? `\`\`\`${getNodeValue(node)}\`\`\`` : getNodeValue(node);
    if (isLinkNode(node)) {
      const label = this.inner(node, true);
      return label && label !== node.url ? `${label} (${node.url})` : node.url;
    }
    if (node.type === 'image') return inLink || !node.alt ? (node.alt ?? '') : `${node.alt} (${node.url})`;
    if (isListNode(node)) return this.renderList(node, 0, (child) => this.nodeToText(child), '\u2022');
    if (isBlockquoteNode(node)) {
      return getNodeChildren(node)
        .map((child) => this.nodeToText(child))
        .join('\n\n');
    }
    if (node.type === 'break') return '\n';
    if (this.channel === 'whatsapp') {
      if (node.type === 'strong') return `*${this.inner(node, inLink)}*`;
      if (node.type === 'emphasis') return `_${this.inner(node, inLink)}_`;
      if (node.type === 'delete') return `~${this.inner(node, inLink)}~`;
      if (node.type === 'inlineCode') return `\`${getNodeValue(node)}\``;
    }
    return this.defaultNodeToText(node, (child) => this.nodeToText(child, inLink));
  }

  // The base class writes a card title in ** marks, which SMS cannot show.
  protected override cardToFallbackText(card: CardElement): string {
    return this.fromMarkdown(super.cardToFallbackText(card));
  }
}
