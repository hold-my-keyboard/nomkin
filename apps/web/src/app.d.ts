declare global {
  namespace App {
    interface Error {
      message: string
      errorId?: string
      detail?: string
    }
    interface Locals {
      user: {
        id: string
        email: string
        name: string
        isAdmin: boolean
        themePreference: { mode: 'system' | 'light' | 'dark'; lightTheme: string; darkTheme: string } | null
      } | null
      householdId: string | null
      householdRole?: 'owner' | 'adult' | 'child' | null
      isManagedProfile?: boolean
      sessionToken: string | null
    }
  }
}

export {}
