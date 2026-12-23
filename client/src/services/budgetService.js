import API from './api'
import {
  isOnline,
  fetchWithOfflineCache,
  getCachedBudget,
  getCachedSummary,
  setStoredObject,
  enqueueOfflineMutation
} from './offlineSyncService'

const BUDGET_KEY = 'xpenz_cached_budget'
const SUMMARY_KEY = 'xpenz_cached_summary'

export const getBudget = () =>
  fetchWithOfflineCache({
    cacheKey: BUDGET_KEY,
    apiCall: () => API.get('/budget'),
    defaultValue: { monthlyBudget: 0, dailyBudget: 0, categoryBudgets: [] }
  })

const offlineSaveBudget = (method, data) => {
  const existing = getCachedBudget() || {}
  const now = new Date()
  const daysInMonth = existing.daysInMonth || new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate()
  const monthlyBudget = Number(data.monthlyBudget ?? existing.monthlyBudget ?? 0)
  const dailyBudget = monthlyBudget > 0 ? Math.round(monthlyBudget / daysInMonth) : 0

  const nextBudget = {
    ...existing,
    ...data,
    monthlyBudget,
    dailyBudget,
    daysInMonth
  }
  setStoredObject(BUDGET_KEY, nextBudget)

  const summary = getCachedSummary()
  if (summary && typeof summary === 'object') {
    const totalExpense = Number(summary.totalExpense) || 0
    const todaySpent = Number(summary.todaySpent) || 0
    const nextSummary = {
      ...summary,
      monthlyBudget,
      budgetRemaining: monthlyBudget - totalExpense,
      dailyBudget,
      todayRemaining: dailyBudget - todaySpent,
      todaySaved: todaySpent <= dailyBudget ? Math.max(0, dailyBudget - todaySpent) : 0,
      isOverspentToday: dailyBudget > 0 && todaySpent > dailyBudget
    }
    setStoredObject(SUMMARY_KEY, nextSummary)
  }

  enqueueOfflineMutation({
    method,
    url: '/budget',
    data,
    entity: 'budget',
    action: 'update',
    localRecord: nextBudget
  })

  return {
    data: {
      success: true,
      offline: true,
      data: nextBudget,
      message: 'Budget saved offline. Will sync when online.'
    }
  }
}

export const setBudget = async (data) => {
  if (!isOnline()) return offlineSaveBudget('post', data)
  try {
    return await API.post('/budget', data)
  } catch (err) {
    if (!err.response || !isOnline()) return offlineSaveBudget('post', data)
    throw err
  }
}

export const updateBudget = async (data) => {
  if (!isOnline()) return offlineSaveBudget('put', data)
  try {
    return await API.put('/budget', data)
  } catch (err) {
    if (!err.response || !isOnline()) return offlineSaveBudget('put', data)
    throw err
  }
}
