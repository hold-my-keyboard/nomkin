// Minimal Manifest V3 Chrome/Edge/Firefox WebExtension type definitions

declare namespace chrome {
  namespace runtime {
    interface LastError {
      message?: string
    }
    interface MessageSender {
      id?: string
      tab?: tabs.Tab
      url?: string
    }
    const lastError: LastError | undefined
    function sendMessage<TReq = unknown, TRes = unknown>(message: TReq): Promise<TRes>
    function sendMessage<TReq = unknown, TRes = unknown>(
      message: TReq,
      callback: (response: TRes) => void,
    ): void
    const onMessage: {
      addListener(
        callback: (
          message: unknown,
          sender: MessageSender,
          sendResponse: (response?: unknown) => void,
        ) => boolean | void,
      ): void
      removeListener(
        callback: (
          message: unknown,
          sender: MessageSender,
          sendResponse: (response?: unknown) => void,
        ) => boolean | void,
      ): void
    }
  }

  namespace storage {
    interface StorageArea {
      get<T = Record<string, unknown>>(keys?: string | string[] | Record<string, unknown> | null): Promise<T>
      set(items: Record<string, unknown>): Promise<void>
      remove(keys: string | string[]): Promise<void>
    }
    const local: StorageArea
    const onChanged: {
      addListener(
        callback: (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, areaName: string) => void,
      ): void
    }
  }

  namespace tabs {
    interface Tab {
      id?: number
      url?: string
      title?: string
      status?: 'loading' | 'complete' | 'unloaded'
      active?: boolean
      windowId?: number
    }
    interface QueryInfo {
      active?: boolean
      currentWindow?: boolean
      url?: string | string[]
    }
    interface CreateProperties {
      url?: string
      active?: boolean
    }
    interface UpdateProperties {
      url?: string
      active?: boolean
    }
    interface TabChangeInfo {
      status?: string
      url?: string
    }
    function query(queryInfo: QueryInfo): Promise<Tab[]>
    function get(tabId: number): Promise<Tab>
    function create(createProperties: CreateProperties): Promise<Tab>
    function update(tabId: number, updateProperties: UpdateProperties): Promise<Tab>
    function sendMessage<TReq = unknown, TRes = unknown>(tabId: number, message: TReq): Promise<TRes>
    const onUpdated: {
      addListener(callback: (tabId: number, changeInfo: TabChangeInfo, tab: Tab) => void): void
      removeListener(callback: (tabId: number, changeInfo: TabChangeInfo, tab: Tab) => void): void
    }
    const onRemoved: {
      addListener(callback: (tabId: number) => void): void
      removeListener(callback: (tabId: number) => void): void
    }
  }

  namespace windows {
    function update(windowId: number, updateInfo: { focused?: boolean }): Promise<unknown>
  }

  namespace alarms {
    interface Alarm {
      name: string
    }
    interface AlarmCreateInfo {
      when?: number
      delayInMinutes?: number
    }
    function create(name: string, alarmInfo: AlarmCreateInfo): void | Promise<void>
    function clear(name?: string): Promise<boolean>
    const onAlarm: {
      addListener(callback: (alarm: Alarm) => void): void
      removeListener(callback: (alarm: Alarm) => void): void
    }
  }
}
