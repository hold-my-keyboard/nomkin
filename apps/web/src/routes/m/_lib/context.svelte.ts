import { getContext, setContext } from 'svelte'
import { createDefaultAiCapabilities } from '@meal-plan/ai'
import {
  createFoodLog,
  fetchAiCapabilities,
  fetchAuthMe,
  fetchHouseholdProviders,
  isPediatricMember,
} from './api'
import type {
  AiCapabilitiesDTO,
  CaptureMethod,
  MealSlot,
  MemberRole,
  MobileHousehold,
  MobileMember,
  MobileUser,
  OfflineCaptureItem,
  ProviderRecordDTO,
} from './types'

const OFFLINE_QUEUE_KEY = 'meal-plan:mobile-offline-queue:v1'
const ACTIVE_MEMBER_KEY = 'meal-plan:mobile-active-member:v1'
const MOBILE_CTX_KEY = 'meal-plan:mobile-shell'

function readOfflineQueue(): OfflineCaptureItem[] {
  if (typeof window === 'undefined') return []
  try {
    const raw = window.localStorage.getItem(OFFLINE_QUEUE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as OfflineCaptureItem[]) : []
  } catch {
    return []
  }
}

function writeOfflineQueue(items: OfflineCaptureItem[]): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(items))
  } catch {
    // ignore storage quota errors
  }
}

export class MobileShellStore {
  authLoaded = $state(false)
  unauthorized = $state(false)
  user = $state<MobileUser | null>(null)
  household = $state<MobileHousehold | null>(null)
  members = $state<MobileMember[]>([])
  activeMemberId = $state<string | null>(null)
  online = $state(true)
  offlineQueue = $state<OfflineCaptureItem[]>([])
  syncingQueue = $state(false)
  serverPendingCount = $state(0)
  quickCaptureSignal = $state(0)
  lastSyncedAt = $state<number>(0)

  capabilities = $state<AiCapabilitiesDTO>(createDefaultAiCapabilities())
  capabilitiesLoaded = $state(false)
  loadingCapabilities = $state(false)
  householdProviders = $state<ProviderRecordDTO[]>([])
  householdProvidersLoaded = $state(false)
  #meHouseholdRole = $state<MemberRole | null>(null)
  #meIsHouseholdAdmin = $state(false)

  activeMember = $derived.by<MobileMember | null>(() => {
    if (!this.members.length) return null
    return this.members.find((m) => m.id === this.activeMemberId) ?? this.members[0] ?? null
  })

  currentUserMember = $derived.by<MobileMember | null>(() => {
    if (!this.user) return null
    return this.members.find((m) => m.userId === this.user!.id) ?? null
  })

  householdRole = $derived<MemberRole | null>(this.currentUserMember?.role ?? this.#meHouseholdRole)

  isHouseholdAdmin = $derived(
    Boolean(
      this.user &&
        (this.currentUserMember
          ? !this.currentUserMember.isManagedProfile &&
            (this.currentUserMember.role === 'owner' || this.currentUserMember.role === 'adult')
          : this.#meIsHouseholdAdmin),
    ),
  )

  voiceReady = $derived(Boolean(this.user) && this.capabilities.voiceReady)
  sttReady = $derived(Boolean(this.user) && this.capabilities.sttReady)
  ttsReady = $derived(Boolean(this.user) && this.capabilities.ttsReady)
  realtimeVoiceReady = $derived(Boolean(this.user) && this.capabilities.realtimeVoiceReady)
  modularVoiceReady = $derived(Boolean(this.user) && this.capabilities.modularVoiceReady)
  chatReady = $derived(Boolean(this.user) && this.capabilities.chatReady)
  selectableVoiceProviderIds = $derived(this.user ? this.capabilities.selectableVoiceProviderIds : [])
  selectableChatProviderIds = $derived(this.user ? this.capabilities.selectableChatProviderIds : [])

  isPediatric = $derived(isPediatricMember(this.activeMember))
  pantryEnabled = $derived(Boolean(this.household?.pantryEnabled))
  totalPendingCount = $derived(this.offlineQueue.length + this.serverPendingCount)

  initClient(): () => void {
    this.offlineQueue = readOfflineQueue()
    if (typeof navigator !== 'undefined') {
      this.online = navigator.onLine
    }
    const savedMember = typeof window !== 'undefined' ? window.localStorage.getItem(ACTIVE_MEMBER_KEY) : null
    if (savedMember) {
      this.activeMemberId = savedMember
    }

    const handleOnline = () => {
      this.online = true
      void this.flushOfflineQueue()
      if (this.user && !this.unauthorized) {
        void this.refreshCapabilities()
        void this.refreshHouseholdProviders()
      }
    }
    const handleOffline = () => {
      this.online = false
    }

    if (typeof window !== 'undefined') {
      window.addEventListener('online', handleOnline)
      window.addEventListener('offline', handleOffline)
    }

    void this.refreshAuth().then(() => {
      if (this.online && this.offlineQueue.length > 0 && !this.unauthorized) {
        void this.flushOfflineQueue()
      }
    })

    return () => {
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', handleOnline)
        window.removeEventListener('offline', handleOffline)
      }
    }
  }

  resetAiState(): void {
    this.capabilities = createDefaultAiCapabilities()
    this.householdProviders = []
    this.capabilitiesLoaded = true
    this.householdProvidersLoaded = true
    this.loadingCapabilities = false
  }

  async refreshCapabilities(): Promise<AiCapabilitiesDTO> {
    if (!this.user || this.unauthorized) {
      this.resetAiState()
      return this.capabilities
    }
    this.loadingCapabilities = true
    try {
      const caps = await fetchAiCapabilities()
      this.capabilities = caps
      return caps
    } catch {
      this.capabilities = createDefaultAiCapabilities()
      return this.capabilities
    } finally {
      this.capabilitiesLoaded = true
      this.loadingCapabilities = false
    }
  }

  async refreshHouseholdProviders(): Promise<ProviderRecordDTO[]> {
    if (!this.user || this.unauthorized) {
      this.householdProviders = []
      this.householdProvidersLoaded = true
      return this.householdProviders
    }
    try {
      const res = await fetchHouseholdProviders()
      this.householdProviders = res.providers
      if (res.capabilities) {
        this.capabilities = res.capabilities
        this.capabilitiesLoaded = true
      }
      return this.householdProviders
    } catch {
      this.householdProviders = []
      return this.householdProviders
    } finally {
      this.householdProvidersLoaded = true
    }
  }

  async refreshAuth(): Promise<void> {
    const result = await fetchAuthMe()
    this.authLoaded = true
    this.unauthorized = result.unauthorized
    if (result.auth) {
      this.user = result.auth.user
      this.household = result.auth.household
      this.members = result.auth.members
      this.#meHouseholdRole = result.auth.householdRole ?? null
      this.#meIsHouseholdAdmin = Boolean(result.auth.isHouseholdAdmin)
      if (result.auth.members.length > 0) {
        const exists = result.auth.members.some((m) => m.id === this.activeMemberId)
        if (!exists) {
          this.activeMemberId = result.auth.activeMemberId ?? result.auth.members[0]!.id
        }
      } else {
        this.activeMemberId = null
      }
    }

    if (result.auth?.user && !result.unauthorized) {
      await Promise.all([this.refreshCapabilities(), this.refreshHouseholdProviders()])
    } else if (result.unauthorized || !result.auth?.user) {
      this.serverPendingCount = 0
      this.resetAiState()
    }
  }

  selectMember(memberId: string): void {
    this.activeMemberId = memberId
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(ACTIVE_MEMBER_KEY, memberId)
    }
  }

  enqueueOfflineCapture(input: {
    memberId: string
    logDate: string
    loggedAt?: string
    mealSlot: MealSlot
    text: string
    captureMethod: CaptureMethod
  }): OfflineCaptureItem {
    const item: OfflineCaptureItem = {
      localId: `offline-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      memberId: input.memberId,
      logDate: input.logDate,
      mealSlot: input.mealSlot,
      title: input.text.trim(),
      rawInputText: input.text.trim(),
      captureMethod: input.captureMethod,
      createdAt: input.loggedAt ?? new Date().toISOString(),
      attempts: 0,
    }
    this.offlineQueue = [item, ...this.offlineQueue]
    writeOfflineQueue(this.offlineQueue)
    return item
  }

  removeOfflineItem(localId: string): void {
    this.offlineQueue = this.offlineQueue.filter((item) => item.localId !== localId)
    writeOfflineQueue(this.offlineQueue)
  }

  async flushOfflineQueue(): Promise<number> {
    if (this.syncingQueue || !this.online || this.offlineQueue.length === 0) return 0
    this.syncingQueue = true
    let synced = 0
    const remaining: OfflineCaptureItem[] = []

    for (const item of this.offlineQueue) {
      const targetMemberId = item.memberId || this.activeMember?.id || undefined
      const res = await createFoodLog({
        memberId: targetMemberId,
        logDate: item.logDate,
        loggedAt: item.createdAt,
        mealSlot: item.mealSlot,
        title: item.title,
        rawInputText: item.rawInputText,
        captureMethod: item.captureMethod,
        enqueueSolidify: true,
        servings: 1,
      })
      if (res.log) {
        synced += 1
      } else {
        remaining.push({
          ...item,
          attempts: item.attempts + 1,
          lastError: res.error,
        })
      }
    }

    this.offlineQueue = remaining
    writeOfflineQueue(remaining)
    this.syncingQueue = false
    if (synced > 0) {
      this.lastSyncedAt = Date.now()
    }
    return synced
  }

  setServerPendingCount(count: number): void {
    this.serverPendingCount = Math.max(0, count)
  }

  triggerQuickCapture(): void {
    this.quickCaptureSignal += 1
  }
}

export function createMobileShellContext(): MobileShellStore {
  const store = new MobileShellStore()
  setContext(MOBILE_CTX_KEY, store)
  return store
}

export function useMobileShell(): MobileShellStore {
  return getContext<MobileShellStore>(MOBILE_CTX_KEY)
}
