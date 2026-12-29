const blockElements = new Set(
  'address blockquote br caption col colgroup dd div dl dt h1 h2 h3 h4 h5 h6 hr li ol p pre table tbody td tfoot th thead tr ul'.split(
    ' '
  )
);

/** Collapse formatting whitespace in XHTML already checked by ElementDefinition. */
export function minifyXhtml(value: string): string {
  // Keep the original markup, including entity spelling and quoted '>' characters.
  const token =
    /[^<]+|<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<\/?([\w:.-]+)(?=[\s/>])(?:[^"'><]|"[^"]*"|'[^']*')*>/y;
  const output: string[] = [];
  const preserveStack: boolean[] = [false];
  let hasContent = false;
  let pendingSpace = -1;

  // Reserve a space in its original position, even across inline tags. Only keep
  // it if more content appears before the next block boundary.
  function space() {
    if (hasContent && pendingSpace === -1) {
      pendingSpace = output.push('') - 1;
    }
  }

  function content(text: string) {
    if (pendingSpace !== -1) {
      output[pendingSpace] = ' ';
      pendingSpace = -1;
    }
    output.push(text);
    hasContent = true;
  }

  while (token.lastIndex < value.length) {
    const match = token.exec(value);
    if (!match) {
      // Leave unsupported markup (e.g. a DOCTYPE) intact.
      return value;
    }
    const part = match[0];
    const preserve = preserveStack.at(-1);
    if (!part.startsWith('<')) {
      if (preserve) {
        content(part);
      } else {
        const text = part.replace(/[ \t\r\n]+/g, ' ');
        if (text.startsWith(' ')) space();
        const words = text.replace(/^ | $/g, '');
        if (words) content(words);
        if (text.endsWith(' ')) space();
      }
    } else if (part.startsWith('<!--') || part.startsWith('<?')) {
      output.push(part);
    } else if (part.startsWith('<![CDATA[')) {
      content(part);
    } else {
      const name = match[1];
      const closing = part.startsWith('</');
      const empty = part.endsWith('/>');
      if (closing) {
        preserveStack.pop();
      } else if (!empty) {
        preserveStack.push(name === 'pre' || preservesSpace(part, preserve));
      }
      const tag = preserve ? part : minifyTag(part);
      if (blockElements.has(name)) {
        pendingSpace = -1;
        hasContent = false;
        output.push(tag);
      } else if (name === 'q') {
        // Generated quotation marks separate outer spaces from padding inside the quote.
        if (closing) pendingSpace = -1;
        content(tag);
        if (!closing && !empty) hasContent = false;
      } else if (name === 'img') {
        content(tag);
      } else {
        output.push(tag);
      }
    }
  }
  return output.join('');
}

function minifyTag(tag: string): string {
  // Match quoted values whole so only whitespace outside them is collapsed.
  return tag.replace(/"[^"]*"|'[^']*'|([ \t\r\n]+)(\/?>)?/g, (match, space, end) =>
    space ? end || ' ' : match
  );
}

function preservesSpace(tag: string, inherited: boolean): boolean {
  if (tag.includes('xml:space')) {
    // Skip quoted values so text inside another attribute cannot mimic xml:space.
    for (const match of tag.matchAll(
      /\sxml:space\s*=\s*["'](preserve|default)["']|"[^"]*"|'[^']*'/g
    )) {
      if (match[1]) return match[1] === 'preserve';
    }
  }
  return inherited;
}
