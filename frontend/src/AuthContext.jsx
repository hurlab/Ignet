import { createContext, useContext, useState, useEffect } from 'react'
import { api, getToken, setToken, removeToken } from './api.js'

const AuthContext = createContext(null)

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null)
  // Only start in the loading state when there is a stored token to verify
  const [loading, setLoading] = useState(() => !!getToken())

  // On mount, verify existing token by fetching profile
  useEffect(() => {
    const token = getToken()
    if (!token) return
    // A sign-in may replace the token while this check is in flight; the result
    // then says nothing about the current one. Only a 401 means the token is bad.
    api.profile()
      .then((data) => { if (getToken() === token) setUser(data) })
      .catch((err) => { if (getToken() === token && err.status === 401) removeToken() })
      .finally(() => setLoading(false))
  }, [])

  async function login(email, password) {
    const data = await api.login(email, password)
    if (!data?.token) throw new Error('Login failed: no token received')
    setToken(data.token)
    const profile = await api.profile()
    setUser(profile)
  }

  async function loginWithToken(token) {
    setToken(token)
    const profile = await api.profile()
    setUser(profile)
  }

  function logout() {
    removeToken()
    setUser(null)
  }

  return (
    <AuthContext.Provider value={{ user, loading, login, loginWithToken, logout }}>
      {children}
    </AuthContext.Provider>
  )
}

// Kept beside its provider: splitting it out only benefits dev-time Fast Refresh
// and would mean a new file plus import changes in every consumer.
// eslint-disable-next-line react-refresh/only-export-components
export function useAuth() {
  return useContext(AuthContext)
}
