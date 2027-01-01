import { createDefaultAiCapabilities } from '@meal-plan/ai'
import { resolveHouseholdPantryLocations } from '@meal-plan/domain'
import { clearAllDrafts, clearDraftsForOtherUsers } from './draft-storage'
import {
  api,
  type AiCapabilitiesDTO,
  type AuthUser,
  type HouseholdDTO,
  type HouseholdMemberDTO,
  type PendingHouseholdLinkDTO,
} from './api'

export interface ToastItem {
  id: string
  message: string
  tone: 'info' | 'success' | 'warning' | 'danger'
}

const ACTIVE_MEMBER_STORAGE_KEY = 'meal-plan:active-member-id:v1'

export function todayIso(): string {
  const now = new Date()
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

export function shiftIsoDate(iso: string, deltaDays: number): string {
  const [y, m, d] = iso.split('-').map(Number)
  const dt = new Date(y ?? 2026, (m ?? 1) - 1, d ?? 1)
  dt.setDate(dt.getDate() + deltaDays)
  const ny = dt.getFullYear()
  const nm = String(dt.getMonth() + 1).padStart(2, '0')
  const nd = String(dt.getDate()).padStart(2, '0')
  return `${ny}-${nm}-${nd}`
}

export function startOfWeekIso(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number)
  const dt = new Date(y ?? 2026, (m ?? 1) - 1, d ?? 1)
  const day = dt.getDay()
  const diff = day === 0 ? -6 : 1 - day // Monday start
  dt.setDate(dt.getDate() + diff)
  const ny = dt.getFullYear()
  const nm = String(dt.getMonth() + 1).padStart(2, '0')
  const nd = String(dt.getDate()).padStart(2, '0')
  return `${ny}-${nm}-${nd}`
}

export function isMemberChild(member: HouseholdMemberDTO | null | undefined): boolean {
  if (!member) return false
  if (member.role === 'child' || member.goalKind === 'child_growth') return true
  if (member.birthYear) {
    const age = new Date().getFullYear() - member.birthYear
    if (age < 18) return true
  }
  return false
}

class AppClientState {
  user = $state<AuthUser | null>(null)
  household = $state<HouseholdDTO | null>(null)
  members = $state<HouseholdMemberDTO[]>([])
  activeMemberId = $state<string | null>(null)
  loadingSession = $state(true)
  sessionError = $state<string | null>(null)
  #meHouseholdRole = $state<'owner' | 'adult' | 'child' | null>(null)
  #meIsHouseholdAdmin = $state(false)

  capabilities = $state<AiCapabilitiesDTO>(createDefaultAiCapabilities())
  loadingCapabilities = $state(false)

  pendingSolidifyCount = $state(0)
  pendingHouseholdLinks = $state<PendingHouseholdLinkDTO[]>([])
  voiceModalOpen = $state(false)
  voiceAgentId = $state('kitchen-chat')
  toasts = $state<ToastItem[]>([])

  activeMember = $derived.by(() => {
    if (!this.members.length) return null
    return this.members.find((m) => m.id === this.activeMemberId) ?? this.members[0] ?? null
  })

  currentUserMember = $derived.by(() => {
    if (!this.user) return null
    return this.members.find((m) => m.userId === this.user!.id) ?? null
  })

  isAdmin = $derived(Boolean(this.user?.isAdmin))
  householdRole = $derived<'owner' | 'adult' | 'child' | null>(
    this.currentUserMember?.role ?? this.#meHouseholdRole,
  )
  isHouseholdAdmin = $derived(
    Boolean(
      this.user &&
        (this.currentUserMember
          ? !this.currentUserMember.isManagedProfile &&
            (this.currentUserMember.role === 'owner' || this.currentUserMember.role === 'adult')
          : this.#meIsHouseholdAdmin),
    ),
  )
  isKidProfile = $derived.by(() => isMemberChild(this.activeMember))
  pantryEnabled = $derived(Boolean(this.household?.pantryEnabled))
  pantryLocations = $derived(resolveHouseholdPantryLocations(this.household?.pantryLocations))
  voiceReady = $derived(Boolean(this.user) && this.capabilities.voiceReady)
  sttReady = $derived(Boolean(this.user) && this.capabilities.sttReady)
  chatReady = $derived(Boolean(this.user) && this.capabilities.chatReady)

  pushToast(message: string, tone: ToastItem['tone'] = 'info', durationMs = 4200) {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
    this.toasts = [...this.toasts, { id, message, tone }]
    if (typeof window !== 'undefined' && durationMs > 0) {
      window.setTimeout(() => {
        this.dismissToast(id)
      }, durationMs)
    }
  }

  dismissToast(id: string) {
    this.toasts = this.toasts.filter((t) => t.id !== id)
  }

  setActiveMember(id: string) {
    this.activeMemberId = id
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(ACTIVE_MEMBER_STORAGE_KEY, id)
    }
  }

  resetCapabilities() {
    this.capabilities = createDefaultAiCapabilities()
  }

  clearSession() {
    this.user = null
    this.household = null
    this.members = []
    this.activeMemberId = null
    this.#meHouseholdRole = null
    this.#meIsHouseholdAdmin = false
    this.pendingSolidifyCount = 0
    this.pendingHouseholdLinks = []
    this.voiceModalOpen = false
    clearAllDrafts()
    this.resetCapabilities()
  }

  async refreshCapabilities(): Promise<AiCapabilitiesDTO> {
    if (!this.user) {
      this.resetCapabilities()
      return this.capabilities
    }
    this.loadingCapabilities = true
    try {
      const caps = await api.getAiCapabilities()
      this.capabilities = caps
      return caps
    } catch {
      this.resetCapabilities()
      return this.capabilities
    } finally {
      this.loadingCapabilities = false
    }
  }

  openVoiceMode(agentId = 'kitchen-chat'): boolean {
    if (!this.voiceReady) {
      this.pushToast(
        'Voice Mode requires an enabled, configured, and verified Realtime voice provider (or STT + TTS + Chat pipeline) in AI Providers.',
        'warning',
      )
      return false
    }
    this.voiceAgentId = agentId
    this.voiceModalOpen = true
    return true
  }

  closeVoiceMode() {
    this.voiceModalOpen = false
  }

  async refreshSession() {
    this.loadingSession = true
    this.sessionError = null
    const prevUserId = this.user?.id ?? null
    const prevHouseholdId = this.household?.id ?? null
    try {
      const me = await api.getMe()
      this.user = me.user
      this.household = me.household
      this.members = me.members
      this.#meHouseholdRole = me.householdRole ?? null
      this.#meIsHouseholdAdmin = Boolean(me.isHouseholdAdmin)
      this.pendingHouseholdLinks = me.pendingHouseholdLinks ?? []

      const stored =
        typeof window !== 'undefined' ? window.localStorage.getItem(ACTIVE_MEMBER_STORAGE_KEY) : null
      if (stored && me.members.some((m) => m.id === stored)) {
        this.activeMemberId = stored
      } else if (me.activeMemberId && me.members.some((m) => m.id === me.activeMemberId)) {
        this.activeMemberId = me.activeMemberId
      } else {
        this.activeMemberId = me.members[0]?.id ?? null
      }

      if (me.user) {
        if (
          (prevUserId && prevUserId !== me.user.id) ||
          (prevHouseholdId && prevHouseholdId !== me.household?.id)
        ) {
          clearAllDrafts()
        } else {
          clearDraftsForOtherUsers(me.user.id)
        }
        await this.refreshCapabilities()
      } else {
        clearAllDrafts()
        this.resetCapabilities()
      }
    } catch (err) {
      this.sessionError = err instanceof Error ? err.message : 'Unable to reach server'
      this.resetCapabilities()
    } finally {
      this.loadingSession = false
    }
  }
}

export const appState = new AppClientState()
