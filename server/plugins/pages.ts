// Which plugin each open page has open. A plugin's commands run only while some page has it open, so the last page to
// leave a plugin (by switching, closing it or dropping its connection) ends them through onLastClosed.
export type OpenPlugin = { pluginId: string; projectId: string; besideSessionId: string | null }

export class OpenPlugins {
  private readonly pages = new Map<string, OpenPlugin>()
  private readonly onLastClosed: (pluginId: string) => void

  constructor(o: { onLastClosed(pluginId: string): void }) {
    this.onLastClosed = o.onLastClosed
  }

  set(pageId: string, open: OpenPlugin | null): void {
    const previous = this.pages.get(pageId)?.pluginId
    if (open) this.pages.set(pageId, open)
    else this.pages.delete(pageId)
    if (previous !== undefined && this.pagesWith(previous).length === 0) this.onLastClosed(previous)
  }

  dropPage(pageId: string): void {
    this.set(pageId, null)
  }

  openIn(pageId: string): OpenPlugin | undefined {
    return this.pages.get(pageId)
  }

  pagesWith(pluginId: string, besideSessionId?: string): string[] {
    return [...this.pages]
      .filter(([, o]) => o.pluginId === pluginId && (besideSessionId === undefined || o.besideSessionId === besideSessionId))
      .map(([pageId]) => pageId)
  }
}
