import API from './api'
import {
  isOnline,
  fetchWithOfflineCache,
  getStoredArray,
  setStoredArray,
  enqueueOfflineMutation,
  applyTransactionDeltaToLocalCache
} from './offlineSyncService'

const SUBS_KEY = 'xpenz_cached_subscriptions'

export const getSubscriptions = () =>
  fetchWithOfflineCache({
    cacheKey: SUBS_KEY,
    apiCall: () => API.get('/subscriptions'),
    defaultValue: []
  })

const offlineCreateSubscription = (data) => {
  const tempId = `offline_sub_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`
  const newSub = { _id: tempId, id: tempId, status: 'active', ...data, isOfflinePending: true }
  setStoredArray(SUBS_KEY, [newSub, ...getStoredArray(SUBS_KEY)])
  enqueueOfflineMutation({
    method: 'post',
    url: '/subscriptions',
    data,
    entity: 'subscription',
    action: 'create',
    tempId,
    localRecord: newSub
  })
  return { data: { success: true, offline: true, data: newSub } }
}

const offlineUpdateSubscription = (id, data) => {
  const updated = getStoredArray(SUBS_KEY).map((s) =>
    String(s._id || s.id) === String(id) ? { ...s, ...data, isOfflinePending: true } : s
  )
  setStoredArray(SUBS_KEY, updated)
  const localRecord = updated.find((s) => String(s._id || s.id) === String(id)) || { _id: id, ...data }
  enqueueOfflineMutation({
    method: 'put',
    url: `/subscriptions/${id}`,
    data,
    entity: 'subscription',
    action: 'update',
    targetId: id,
    localRecord
  })
  return { data: { success: true, offline: true, data: localRecord } }
}

const offlineDeleteSubscription = (id) => {
  setStoredArray(SUBS_KEY, getStoredArray(SUBS_KEY).filter((s) => String(s._id || s.id) !== String(id)))
  enqueueOfflineMutation({
    method: 'delete',
    url: `/subscriptions/${id}`,
    entity: 'subscription',
    action: 'delete',
    targetId: id
  })
  return { data: { success: true, offline: true } }
}

const offlineDeductNow = (id) => {
  const sub = getStoredArray(SUBS_KEY).find((s) => String(s._id || s.id) === String(id))
  if (sub && Number(sub.amount) > 0) {
    applyTransactionDeltaToLocalCache({
      type: 'expense',
      amount: Number(sub.amount),
      accountId: sub.accountId,
      transactionDate: new Date().toISOString()
    })
  }
  enqueueOfflineMutation({
    method: 'post',
    url: `/subscriptions/${id}/deduct`,
    entity: 'subscription',
    action: 'deduct',
    targetId: id
  })
  return { data: { success: true, offline: true } }
}

export const createSubscription = async (data) => {
  if (!isOnline()) return offlineCreateSubscription(data)
  try {
    return await API.post('/subscriptions', data)
  } catch (err) {
    if (!err.response || !isOnline()) return offlineCreateSubscription(data)
    throw err
  }
}

export const updateSubscription = async (id, data) => {
  if (!isOnline()) return offlineUpdateSubscription(id, data)
  try {
    return await API.put(`/subscriptions/${id}`, data)
  } catch (err) {
    if (!err.response || !isOnline()) return offlineUpdateSubscription(id, data)
    throw err
  }
}

export const deleteSubscription = async (id) => {
  if (!isOnline()) return offlineDeleteSubscription(id)
  try {
    return await API.delete(`/subscriptions/${id}`)
  } catch (err) {
    if (!err.response || !isOnline()) return offlineDeleteSubscription(id)
    throw err
  }
}

export const triggerDeductionNow = async (id) => {
  if (!isOnline()) return offlineDeductNow(id)
  try {
    return await API.post(`/subscriptions/${id}/deduct`)
  } catch (err) {
    if (!err.response || !isOnline()) return offlineDeductNow(id)
    throw err
  }
}
