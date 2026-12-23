import API from './api'
import {
  isOnline,
  fetchWithOfflineCache,
  getStoredArray,
  setStoredArray,
  enqueueOfflineMutation
} from './offlineSyncService'

const INS_KEY = 'xpenz_cached_insurances'

export const getInsurances = () =>
  fetchWithOfflineCache({
    cacheKey: INS_KEY,
    apiCall: () => API.get('/insurances'),
    defaultValue: []
  })

const offlineAddInsurance = (data) => {
  const tempId = `offline_ins_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`
  const newItem = { _id: tempId, id: tempId, status: 'active', ...data, isOfflinePending: true }
  setStoredArray(INS_KEY, [newItem, ...getStoredArray(INS_KEY)])
  enqueueOfflineMutation({
    method: 'post',
    url: '/insurances',
    data,
    entity: 'insurance',
    action: 'create',
    tempId,
    localRecord: newItem
  })
  return { data: { success: true, offline: true, data: newItem } }
}

const offlineUpdateInsurance = (id, data) => {
  const updated = getStoredArray(INS_KEY).map((i) =>
    String(i._id || i.id) === String(id) ? { ...i, ...data, isOfflinePending: true } : i
  )
  setStoredArray(INS_KEY, updated)
  const localRecord = updated.find((i) => String(i._id || i.id) === String(id)) || { _id: id, ...data }
  enqueueOfflineMutation({
    method: 'put',
    url: `/insurances/${id}`,
    data,
    entity: 'insurance',
    action: 'update',
    targetId: id,
    localRecord
  })
  return { data: { success: true, offline: true, data: localRecord } }
}

const offlineDeleteInsurance = (id) => {
  setStoredArray(INS_KEY, getStoredArray(INS_KEY).filter((i) => String(i._id || i.id) !== String(id)))
  enqueueOfflineMutation({
    method: 'delete',
    url: `/insurances/${id}`,
    entity: 'insurance',
    action: 'delete',
    targetId: id
  })
  return { data: { success: true, offline: true } }
}

export const addInsurance = async (data) => {
  if (!isOnline()) return offlineAddInsurance(data)
  try {
    return await API.post('/insurances', data)
  } catch (err) {
    if (!err.response || !isOnline()) return offlineAddInsurance(data)
    throw err
  }
}

export const updateInsurance = async (id, data) => {
  if (!isOnline()) return offlineUpdateInsurance(id, data)
  try {
    return await API.put(`/insurances/${id}`, data)
  } catch (err) {
    if (!err.response || !isOnline()) return offlineUpdateInsurance(id, data)
    throw err
  }
}

export const deleteInsurance = async (id) => {
  if (!isOnline()) return offlineDeleteInsurance(id)
  try {
    return await API.delete(`/insurances/${id}`)
  } catch (err) {
    if (!err.response || !isOnline()) return offlineDeleteInsurance(id)
    throw err
  }
}
