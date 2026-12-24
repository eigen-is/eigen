// A doc's code block: TipTap's, colored by the highlighter its caller hands the schema, with the class that names its
// language. The editor draws a block through this node. The server's export and preview write the highlighted code
// themselves and take only the class from here.

import CodeBlockLowlight from '@tiptap/extension-code-block-lowlight';

// A peer can store any JSON as the language, and after a space one of Eigen's own utilities would lay the code over
// the page. parseHTML reads one class, so a language that Eigen stores holds no whitespace.
export function codeLanguageClass(language: unknown): string | null {
    return typeof language === 'string' && /^\S+$/.test(language) ? `language-${language}` : null;
}

export const EigenCodeBlock = CodeBlockLowlight.extend({
    renderHTML({ node, HTMLAttributes }) {
        return ['pre', HTMLAttributes, ['code', { class: codeLanguageClass(node.attrs['language']) }, 0]];
    },
});
