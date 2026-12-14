import { memo, useRef } from 'react'
import type { ComponentProps } from 'react'
import ReactMarkdown from 'react-markdown'
import type { Components, ExtraProps } from 'react-markdown'
import rehypeHighlight from 'rehype-highlight'
import remarkBreaks from 'remark-breaks'
import remarkGfm from 'remark-gfm'
import { CodeBox } from '../ui/CodeBox.tsx'

const remarkPlugins = [remarkGfm, remarkBreaks]
const rehypePlugins: [typeof rehypeHighlight, { detect: boolean; ignoreMissing: boolean }][] = [
  [rehypeHighlight, { detect: false, ignoreMissing: true }],
]

/** A fenced block. Highlighting wraps tokens in spans, so the copied text is the rendered text, not the children. */
function CodeBlock({ node: _node, ...props }: ComponentProps<'pre'> & ExtraProps) {
  const pre = useRef<HTMLPreElement>(null)
  return (
    <CodeBox text={() => (pre.current?.textContent ?? '').replace(/\n$/, '')}>
      <pre ref={pre} {...props} />
    </CodeBox>
  )
}

const components: Components = {
  pre: CodeBlock,
  a:({ node: _node, ...props }) => <a {...props} target="_blank" rel="noopener noreferrer" />,
  // Remote images would be fetched automatically and leak to the host: show a link instead.
  img: ({ src, alt }) =>
    typeof src === 'string' ? (
      <a href={src} target="_blank" rel="noopener noreferrer">
        {alt || src}
      </a>
    ) : null,
}

/** Assistant text. Default URL filtering stays on (no javascript: links) and raw HTML is never enabled. */
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="markdown">
      <ReactMarkdown remarkPlugins={remarkPlugins} rehypePlugins={rehypePlugins} components={components}>
        {text}
      </ReactMarkdown>
    </div>
  )
})
