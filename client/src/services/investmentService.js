import API from './api'
import {
  isOnline,
  fetchWithOfflineCache,
  getStoredArray,
  setStoredArray,
  enqueueOfflineMutation
} from './offlineSyncService'

const INV_KEY = 'xpenz_cached_investments'

export const getInvestments = () =>
  fetchWithOfflineCache({
    cacheKey: INV_KEY,
    apiCall: () => API.get('/investments'),
    defaultValue: []
  })

const offlineAddInvestment = (data) => {
  const tempId = `offline_inv_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`
  const newItem = { _id: tempId, id: tempId, ...data, isOfflinePending: true }
  setStoredArray(INV_KEY, [newItem, ...getStoredArray(INV_KEY)])
  enqueueOfflineMutation({
    method: 'post',
    url: '/investments',
    data,
    entity: 'investment',
    action: 'create',
    tempId,
    localRecord: newItem
  })
  return { data: { success: true, offline: true, data: newItem } }
}

const offlineUpdateInvestment = (id, data) => {
  const updated = getStoredArray(INV_KEY).map((i) =>
    String(i._id || i.id) === String(id) ? { ...i, ...data, isOfflinePending: true } : i
  )
  setStoredArray(INV_KEY, updated)
  const localRecord = updated.find((i) => String(i._id || i.id) === String(id)) || { _id: id, ...data }
  enqueueOfflineMutation({
    method: 'put',
    url: `/investments/${id}`,
    data,
    entity: 'investment',
    action: 'update',
    targetId: id,
    localRecord
  })
  return { data: { success: true, offline: true, data: localRecord } }
}

const offlineDeleteInvestment = (id) => {
  setStoredArray(INV_KEY, getStoredArray(INV_KEY).filter((i) => String(i._id || i.id) !== String(id)))
  enqueueOfflineMutation({
    method: 'delete',
    url: `/investments/${id}`,
    entity: 'investment',
    action: 'delete',
    targetId: id
  })
  return { data: { success: true, offline: true } }
}

export const addInvestment = async (data) => {
  if (!isOnline()) return offlineAddInvestment(data)
  try {
    return await API.post('/investments', data)
  } catch (err) {
    if (!err.response || !isOnline()) return offlineAddInvestment(data)
    throw err
  }
}

export const updateInvestment = async (id, data) => {
  if (!isOnline()) return offlineUpdateInvestment(id, data)
  try {
    return await API.put(`/investments/${id}`, data)
  } catch (err) {
    if (!err.response || !isOnline()) return offlineUpdateInvestment(id, data)
    throw err
  }
}

export const deleteInvestment = async (id) => {
  if (!isOnline()) return offlineDeleteInvestment(id)
  try {
    return await API.delete(`/investments/${id}`)
  } catch (err) {
    if (!err.response || !isOnline()) return offlineDeleteInvestment(id)
    throw err
  }
}
