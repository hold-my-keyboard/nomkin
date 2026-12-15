import EditorWorker from 'monaco-editor/editor/editor.worker.js?worker'
import JsonWorker from 'monaco-editor/language/json/json.worker.js?worker'
import CssWorker from 'monaco-editor/language/css/css.worker.js?worker'
import HtmlWorker from 'monaco-editor/language/html/html.worker.js?worker'
import TsWorker from 'monaco-editor/language/typescript/ts.worker.js?worker'

let configured = false

export function ensureMonacoEnvironment(): void {
  if (typeof window === 'undefined' || configured) return
  configured = true

  const g = globalThis as typeof globalThis & {
    MonacoEnvironment?: {
      getWorker?: (workerId: string, label: string) => Worker | Promise<Worker>
      getWorkerUrl?: (workerId: string, label: string) => string
    }
  }

  if (g.MonacoEnvironment?.getWorker || g.MonacoEnvironment?.getWorkerUrl) {
    return
  }

  g.MonacoEnvironment = {
    ...g.MonacoEnvironment,
    getWorker(_workerId: string, label: string) {
      if (label === 'json') return new JsonWorker()
      if (label === 'css' || label === 'scss' || label === 'less') return new CssWorker()
      if (label === 'html' || label === 'handlebars' || label === 'razor') return new HtmlWorker()
      if (label === 'typescript' || label === 'javascript') return new TsWorker()
      return new EditorWorker()
    },
  }
}
