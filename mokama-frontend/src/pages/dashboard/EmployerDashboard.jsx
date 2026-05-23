import { Routes, Route, useNavigate } from 'react-router-dom'
import { useState, useEffect, useCallback } from 'react'
import { api } from '../../api/AuthContext'
import { useAuth } from '../../api/AuthContext'
import DashboardLayout, { HonourBadge, StatusBadge } from '../../components/DashboardLayout'
import toast from 'react-hot-toast'
import {
  LayoutDashboard, PlusCircle, Users, Briefcase, Clock,
  User, Bell, CheckCircle, MapPin, IndianRupee, Calendar,
  Search, Star, RefreshCw, Loader, ChevronRight, AlertCircle,
  Trash2, Eye, X, FileText, Shield
} from 'lucide-react'
import { formatDate, timeAgo } from '../../utils/honour'
import StatusBanner from '../../components/StatusBanner'
import ProfileCompleteness from '../../components/ProfileCompleteness'
import useSocket from '../../socket/useSocket'
import CreateJob          from './CreateJob'
import DisputeCenter      from './DisputeCenter'
import CountdownTimer     from '../../components/CountdownTimer'
import PendingActionBanner from '../../components/PendingActionBanner'
import JobTimeline        from '../../components/JobTimeline'
import RestrictionBanner  from '../../components/RestrictionBanner'

const NAV = [
  { href: '/employer/dashboard', label: 'Dashboard', icon: <LayoutDashboard size={16} /> },
  { href: '/employer/dashboard/create-job', label: 'Create Job', icon: <PlusCircle size={16} /> },
  { href: '/employer/dashboard/workers', label: 'Find Workers', icon: <Users size={16} /> },
  { href: '/employer/dashboard/active-jobs', label: 'Active Jobs', icon: <Briefcase size={16} /> },
  { href: '/employer/dashboard/history', label: 'Job History', icon: <Clock size={16} /> },
  { href: '/employer/dashboard/profile', label: 'Profile', icon: <User size={16} /> },
  { href: '/employer/dashboard/disputes',      label: 'Disputes',      icon: <Shield size={16} /> },
  { href: '/employer/dashboard/notifications', label: 'Notifications', icon: <Bell size={16} /> },
]

function StatCard({ label, value, icon, color = 'brand' }) {
  const colors = { brand: 'bg-[#ff2400]/10 text-[#ff2400]', amber: 'bg-[#ff2400]/10 text-[#ff3a1a]', violet: 'bg-violet-500/10 text-violet-400', emerald: 'bg-emerald-500/10 text-emerald-400' }
  return (
    <div className="card hover:shadow-card-hover transition-all">
      <div className={`w-10 h-10 rounded-xl flex items-center justify-center mb-3 ${colors[color]}`}>{icon}</div>
      <div className="text-2xl font-extrabold text-white">{value ?? '—'}</div>
      <div className="text-sm text-[#6b6b6b] mt-0.5">{label}</div>
    </div>
  )
}

function Spinner() {
  return <div className="flex justify-center py-20"><div className="w-8 h-8 border-2 border-brand-500 border-t-transparent rounded-full animate-spin" /></div>
}
function EmptyState({ icon, title, desc }) {
  return (
    <div className="card text-center py-16">
      <div className="text-[#2a2a2a] flex justify-center mb-3">{icon}</div>
      <div className="font-semibold text-[#e0e0e0]">{title}</div>
      <div className="text-sm text-[#4a4a4a] mt-1">{desc}</div>
    </div>
  )
}

/* ─── Overview ─── */
function Overview() {
  const { user, updateUser } = useAuth()
  const navigate = useNavigate()
  const [stats, setStats] = useState(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    api.get('/employer/dashboard')
      .then(r => { setStats(r.data.stats); updateUser({ honourScore: r.data.stats.honourScore }) })
      .catch(() => toast.error('Failed to load'))
      .finally(() => setLoading(false))
  }, [])

  useSocket({
    requestAccepted: (data) => {
      toast.success(`${data.workerName} accepted your job request!`)
      load()
    },
    requestRejected: (data) => {
      toast.error(`${data.workerName} rejected your job request`)
      load()
    },
  })

  if (loading) return <Spinner />
  return (
    <div className="space-y-6 animate-fade-in">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-extrabold text-white">Hello, {user?.name?.split(' ')[0]} 👋</h1>
          <p className="text-[#6b6b6b] text-sm mt-1">Manage your jobs and workforce</p>
        </div>
        <button
          className="btn-primary shrink-0 disabled:opacity-50 disabled:cursor-not-allowed"
          onClick={() => {
            if (user?.status !== 'approved') {
              toast.error('Your account is pending admin approval. You cannot post jobs yet.')
              return
            }
            navigate('/employer/dashboard/create-job')
          }}
          title={user?.status !== 'approved' ? 'Account not yet approved by admin' : ''}
        >
          <PlusCircle size={16} /> Post a Job
          {user?.status !== 'approved' && (
            <span className="ml-1 text-xs opacity-70">(Pending)</span>
          )}
        </button>
      </div>

      {/* ── Account Status Banner ── */}
      <StatusBanner />

      {/* ── Profile Completeness ── */}
      <ProfileCompleteness user={user} role="employer" />

      <div className="card flex items-center gap-6 bg-[#141414] border border-[#2a2a2a]">
        <HonourBadge score={user?.honourScore} />
        <div>
          <div className="text-sm font-semibold text-[#e0e0e0] mb-1">Your Honour Score</div>
          <div className="text-xs text-[#6b6b6b]">Pay workers on time to maintain a high score</div>
        </div>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <StatCard label="Active Jobs" value={stats?.activeJobs} icon={<Briefcase size={18} />} color="brand" />
        <StatCard label="Open Jobs" value={stats?.openJobs} icon={<PlusCircle size={18} />} color="violet" />
        <StatCard label="Completed Jobs" value={stats?.completedJobs} icon={<CheckCircle size={18} />} color="emerald" />
        <StatCard label="Honour Score" value={user?.honourScore} icon={<Star size={18} />} color="amber" />
      </div>
    </div>
  )
}

/* ─── Find Workers ─── */
function FindWorkers() {
  const [workers, setWorkers] = useState([])
  const [workerTypes, setWorkerTypes] = useState([])
  const [jobs, setJobs] = useState([])
  const [loading, setLoading] = useState(false)
  const [sendingTo, setSendingTo] = useState(null)
  const [filters, setFilters] = useState({ workerType: '', pincode: '' })
  const [selectedJob, setSelectedJob] = useState('')

  useEffect(() => {
    api.get('/auth/categories').then(r => setWorkerTypes(r.data.workerTypes || []))
    api.get('/jobs/employer?status=OPEN').then(r => setJobs(r.data.jobs || []))
  }, [])

  const search = async () => {
    setLoading(true)
    try {
      const params = new URLSearchParams(filters).toString()
      const res = await api.get(`/jobs/search-workers?${params}`)
      setWorkers(res.data.workers || [])
    } catch { toast.error('Search failed') }
    finally { setLoading(false) }
  }

  const sendRequest = async (workerId) => {
    if (!selectedJob) return toast.error('Please select a job first')
    setSendingTo(workerId)
    try {
      await api.post('/jobs/send-request', { jobId: selectedJob, workerId })
      toast.success('Job request sent!')
    } catch (err) { toast.error(err.response?.data?.message || 'Failed to send request') }
    finally { setSendingTo(null) }
  }

  return (
    <div className="space-y-5 animate-fade-in">
      <h1 className="text-xl font-extrabold text-white">Find Workers</h1>
      <div className="card space-y-4">
        <div className="grid sm:grid-cols-3 gap-3">
          <select className="input" value={filters.workerType} onChange={e => setFilters(p => ({ ...p, workerType: e.target.value }))}>
            <option value="">All Worker Types</option>
            {workerTypes.map(w => <option key={w._id} value={w.name}>{w.name}</option>)}
          </select>
          <input className="input" placeholder="Pincode (optional)" maxLength={6} value={filters.pincode} onChange={e => setFilters(p => ({ ...p, pincode: e.target.value }))} />
          <button className="btn-primary justify-center" onClick={search} disabled={loading}>
            {loading ? <Loader size={15} className="animate-spin" /> : <Search size={15} />} Search
          </button>
        </div>
        {jobs.length > 0 && (
          <div>
            <label className="label">Select job to send request with</label>
            <select className="input" value={selectedJob} onChange={e => setSelectedJob(e.target.value)}>
              <option value="">— Select a job —</option>
              {jobs.map(j => <option key={j._id} value={j._id}>{j.title} (₹{j.wage}/{j.jobType === 'per_hour' ? 'hr' : 'day'})</option>)}
            </select>
          </div>
        )}
      </div>

      {workers.length === 0 && !loading ? (
        <EmptyState icon={<Users size={32} />} title="No workers found" desc="Try different filters or search all worker types" />
      ) : (
        <div className="grid sm:grid-cols-2 gap-4">
          {workers.map(w => (
            <div key={w._id} className="card hover:shadow-card-hover transition-all">
              <div className="flex items-start justify-between gap-3 mb-3">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 bg-[#ff2400]/10 border border-[#ff2400]/20 rounded-xl flex items-center justify-center text-[#ff2400] font-bold text-sm">
                    {w.name?.[0]?.toUpperCase()}
                  </div>
                  <div>
                    <div className="font-semibold text-white">{w.name}</div>
                    <div className="text-xs text-[#6b6b6b]">{w.workerTypeName} · {w.experience}yr exp</div>
                  </div>
                </div>
                <HonourBadge score={w.honourScore} small />
              </div>
              <div className="text-xs text-[#4a4a4a] flex items-center gap-2 flex-wrap mb-3">
                <span className="flex items-center gap-1"><MapPin size={11} /> {w.address?.substring(0, 40)}, {w.pincode}</span>
                {w.availabilityStatus && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-semibold bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 inline-block" />Available Now
                  </span>
                )}
              </div>
              <button
                onClick={() => sendRequest(w._id)}
                disabled={sendingTo === w._id || !selectedJob}
                className="btn-primary w-full justify-center text-xs py-2">
                {sendingTo === w._id ? <Loader size={13} className="animate-spin" /> : <ChevronRight size={13} />}
                Send Request
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

/* ─── Job Detail Modal ─── */
function JobDetailModal({ job, onClose }) {
  if (!job) return null
  const isPerHour = job.jobType === 'per_hour'
  const wageLabel = isPerHour ? `₹${job.wage}/hr` : `₹${job.wage}/day`

  const Field = ({ label, value }) => value ? (
    <div>
      <div className="text-[10px] text-[#444] font-semibold uppercase tracking-widest mb-1">{label}</div>
      <div className="text-sm text-white capitalize">{value}</div>
    </div>
  ) : null

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/75 backdrop-blur-sm" onClick={onClose} />
      <div className="relative w-full max-w-lg bg-[#111] border border-[#222] rounded-2xl shadow-2xl animate-scale-in overflow-y-auto max-h-[90vh]">
        <div className="p-5">

          {/* Header */}
          <div className="flex items-start justify-between gap-3 mb-5">
            <div>
              <div className="flex items-center gap-2 flex-wrap mb-1">
                <h3 className="font-bold text-white text-lg">{job.title}</h3>
                <StatusBadge status={job.status} />
                {isPerHour
                  ? <span className="text-xs px-2 py-0.5 rounded-full bg-violet-500/10 text-violet-400 border border-violet-500/20 font-semibold">⏱ Hourly</span>
                  : <span className="text-xs px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 font-semibold">📅 Per Day</span>
                }
                {job.urgency === 'urgent' && (
                  <span className="text-xs px-2 py-0.5 rounded-full bg-[#ff2400]/10 text-[#ff2400] border border-[#ff2400]/20 font-semibold">🚨 Urgent</span>
                )}
              </div>
              <div className="text-xs text-[#555]">Posted {formatDate(job.createdAt)}</div>
            </div>
            <button onClick={onClose} className="text-[#444] hover:text-white transition-colors shrink-0 mt-1">
              <X size={18} />
            </button>
          </div>

          {/* Pay highlight */}
          <div className="flex items-center gap-2 px-4 py-3 rounded-xl bg-[#ff2400]/8 border border-[#ff2400]/20 mb-4">
            <IndianRupee size={16} className="text-[#ff2400] shrink-0" />
            <span className="text-lg font-extrabold text-[#ff2400]">{wageLabel}</span>
            <span className="text-xs text-[#555] ml-1">· via {job.paymentMode?.toUpperCase() || 'Cash'}</span>
          </div>

          {/* Location */}
          <div className="rounded-xl border border-[#1e1e1e] bg-[#0a0a0a] overflow-hidden mb-3">
            <div className="px-4 py-2.5 border-b border-[#1e1e1e] flex items-center gap-2">
              <MapPin size={13} className="text-[#ff2400]" />
              <span className="text-xs font-bold text-white">Location</span>
            </div>
            <div className="p-4 grid grid-cols-2 gap-3">
              <Field label="Address" value={job.address} />
              <Field label="Landmark" value={job.landmark} />
              <Field label="State" value={job.state} />
              <Field label="District" value={job.district} />
              <Field label="Block" value={job.block} />
              <Field label="Pincode" value={job.pincode} />
            </div>
          </div>

          {/* Schedule */}
          <div className="rounded-xl border border-[#1e1e1e] bg-[#0a0a0a] overflow-hidden mb-3">
            <div className="px-4 py-2.5 border-b border-[#1e1e1e] flex items-center gap-2">
              <Calendar size={13} className="text-[#ff2400]" />
              <span className="text-xs font-bold text-white">Schedule</span>
            </div>
            <div className="p-4 grid grid-cols-2 gap-3">
              <Field label="Start Date" value={formatDate(job.startDate)} />
              {!isPerHour && (
                <>
                  <Field label="Duration" value={`${job.numberOfDays} day${job.numberOfDays > 1 ? 's' : ''}`} />
                  <Field label="End Date" value={job.endDate ? formatDate(job.endDate) : '—'} />
                  <Field label="Report Time" value={job.reportTime} />
                  <Field label="Work Shift" value={job.workShift?.replace(/_/g, ' ')} />
                  {job.workingDays?.length > 0 && (
                    <div className="col-span-2">
                      <div className="text-[10px] text-[#444] font-semibold uppercase tracking-widest mb-1.5">Working Days</div>
                      <div className="flex flex-wrap gap-1.5">
                        {job.workingDays.map(d => (
                          <span key={d} className="text-xs px-2 py-0.5 rounded-lg bg-[#1a1a1a] border border-[#222] text-[#888]">{d}</span>
                        ))}
                      </div>
                    </div>
                  )}
                  <Field label="Break" value={job.breakIncluded ? '1 hour break included' : 'No break'} />
                </>
              )}
              {isPerHour && (
                <>
                  <Field label="Arrival Time" value={job.arrivalTime} />
                  <Field label="Est. Duration" value={`${job.estimatedHours} hr${job.estimatedHours !== 1 ? 's' : ''}`} />
                  <Field label="Flexibility" value={job.flexibility} />
                </>
              )}
            </div>
          </div>

          {/* Requirements */}
          <div className="rounded-xl border border-[#1e1e1e] bg-[#0a0a0a] overflow-hidden mb-3">
            <div className="px-4 py-2.5 border-b border-[#1e1e1e] flex items-center gap-2">
              <FileText size={13} className="text-[#ff2400]" />
              <span className="text-xs font-bold text-white">Requirements</span>
            </div>
            <div className="p-4 grid grid-cols-2 gap-3">
              <Field label="Worker Type" value={job.workerTypeName} />
              <Field label="Workers Needed" value={String(job.workersNeeded || 1)} />
              <Field label="Experience" value={job.experienceRequired?.replace(/-/g, ' ')} />
              <Field label="Gender Preference" value={job.genderPreference} />
            </div>
            {job.description && (
              <div className="px-4 pb-4">
                <div className="text-[10px] text-[#444] font-semibold uppercase tracking-widest mb-1">Description</div>
                <div className="text-sm text-[#888] leading-relaxed">{job.description}</div>
              </div>
            )}
          </div>

          <button onClick={onClose} className="btn-ghost w-full justify-center mt-1">Close</button>
        </div>
      </div>
    </div>
  )
}

/* ─── Active Jobs ─── */
function ActiveJobs() {
  const [jobs,       setJobs]       = useState([])
  const [loading,    setLoading]    = useState(true)
  const [acting,     setActing]     = useState(null)
  const [detailJob,  setDetailJob]  = useState(null)   // job to show details
  const [deleteJob,  setDeleteJob]  = useState(null)   // job pending delete confirm

  const load = useCallback(async () => {
    try {
      const res = await api.get('/jobs/employer')
      const active = (res.data.jobs || []).filter(j =>
        !['COMPLETED', 'CANCELLED', 'EXPIRED'].includes(j.status)
      )
      setJobs(active)
    } catch { toast.error('Failed to load') }
    finally { setLoading(false) }
  }, [])

  useEffect(() => { load() }, [load])

  useSocket({
    requestAccepted:   (d) => { toast.success(`✅ ${d.workerName} accepted: ${d.jobTitle}`);  load() },
    requestRejected:   (d) => { toast.error(`❌ ${d.workerName} rejected: ${d.jobTitle}`);    load() },
    workerArrived:     (d) => { toast.success(`📍 Worker arrived: ${d.jobTitle}`);             load() },
    dailyPayConfirmed: (d) => { toast.success(`💰 Payment confirmed: ${d.jobTitle}`); if (d.isCompleted) toast.success('🎉 Job completed!'); load() },
    hourlyWorkDone:    (d) => { toast.success(`🏁 Work done: ₹${d.totalAmount}`);              load() },
  })

  const action = async (jobId, endpoint, msg, body = null) => {
    setActing(jobId + endpoint)
    try {
      await api.patch(`/jobs/${jobId}/${endpoint}`, body || {})
      toast.success(msg); load()
    } catch (err) { toast.error(err.response?.data?.message || 'Action failed') }
    finally { setActing(null) }
  }

  const confirmDelete = async () => {
    if (!deleteJob) return
    setActing(deleteJob._id + 'cancel')
    try {
      await api.patch(`/jobs/${deleteJob._id}/cancel`)
      toast.success(`"${deleteJob.title}" deleted`)
      setDeleteJob(null); load()
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to delete job')
    } finally { setActing(null) }
  }

  const wageLabel = (job) => job.jobType === 'per_hour' ? `₹${job.wage}/hr` : `₹${job.wage}/day`

  if (loading) return <Spinner />

  return (
    <div className="space-y-5 animate-fade-in">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-extrabold text-white">Active Jobs</h1>
        <button onClick={load} className="btn-ghost text-xs"><RefreshCw size={14} /></button>
      </div>

      <RestrictionBanner role="employer" />

      {jobs.length === 0 ? (
        <EmptyState icon={<Briefcase size={32} />} title="No active jobs" desc="Post a job to get started" />
      ) : (
        <div className="space-y-4">
          {jobs.map(job => (
            <div key={job._id} className="card hover:shadow-card-hover transition-all">

              {/* Header */}
              <div className="flex items-start justify-between gap-4 mb-3">
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap mb-1">
                    <span className="font-bold text-white">{job.title}</span>
                    <StatusBadge status={job.status} />
                    {job.jobType === 'per_hour' && (
                      <span className="text-xs px-2 py-0.5 rounded-full bg-violet-500/10 text-violet-400 border border-violet-500/20 font-semibold">⏱ Hourly</span>
                    )}
                    {job.urgency === 'urgent' && (
                      <span className="text-xs px-2 py-0.5 rounded-full bg-[#ff2400]/10 text-[#ff2400] border border-[#ff2400]/20 font-semibold">🚨 Urgent</span>
                    )}
                  </div>
                  <div className="text-sm text-[#6b6b6b] space-y-1">
                    <div className="flex items-center gap-1.5"><IndianRupee size={13} /> {wageLabel(job)}</div>
                    <div className="flex items-center gap-1.5"><MapPin size={13} /> {job.address}{job.district ? `, ${job.district}` : ''}</div>
                    <div className="flex items-center gap-1.5"><Calendar size={13} />
                      {job.jobType === 'per_day'
                        ? `Start: ${formatDate(job.startDate)} · ${job.numberOfDays} day${job.numberOfDays > 1 ? 's' : ''}`
                        : `Date: ${formatDate(job.startDate)} · ~${job.estimatedHours} hr${job.estimatedHours !== 1 ? 's' : ''}`}
                    </div>
                    {job.worker && (
                      <div className="flex items-center gap-1.5">
                        <Users size={13} /> Worker: {job.worker.name}
                        <HonourBadge score={job.worker.honourScore} small />
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Pending action banner */}
              {job.pendingAction?.waitingFor && (
                <PendingActionBanner pendingAction={job.pendingAction} role="employer" jobId={job._id} className="mb-3" />
              )}

              {/* Per day work log dots */}
              {job.jobType === 'per_day' && job.workLog?.length > 0 && (
                <div className="mb-3 p-3 rounded-xl bg-[#0e0e0e] border border-[#1e1e1e]">
                  <div className="text-xs text-[#555] font-semibold mb-2 uppercase tracking-wider">
                    Progress — {job.totalDaysLogged || 0}/{job.workLog.length} days paid
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {job.workLog.map((log, i) => (
                      <span key={i} className={`w-7 h-7 rounded-lg flex items-center justify-center text-xs font-bold
                        ${log.dayStatus === 'paid'        ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/20' :
                          log.dayStatus === 'completed'   ? 'bg-[#ff2400]/15 text-[#ff2400] border border-[#ff2400]/20' :
                          log.dayStatus === 'in_progress' ? 'bg-violet-500/15 text-violet-400 border border-violet-500/20' :
                          log.dayStatus === 'absent'      ? 'bg-red-500/15 text-red-400 border border-red-500/20' :
                          'bg-[#1a1a1a] text-[#333] border border-[#222]'}`}>
                        {i + 1}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {/* Per hour time log */}
              {job.jobType === 'per_hour' && job.timeLog?.startedAt && (
                <div className="mb-3 p-3 rounded-xl bg-[#0e0e0e] border border-[#1e1e1e]">
                  <div className="text-xs text-[#555] font-semibold uppercase tracking-wider mb-1.5">Time Log</div>
                  <div className="grid grid-cols-2 gap-2 text-xs text-[#6b6b6b]">
                    {job.timeLog.startedAt && <span>Started: {new Date(job.timeLog.startedAt).toLocaleTimeString('en-IN',{hour:'2-digit',minute:'2-digit'})}</span>}
                    {job.timeLog.completedAt && <span>Completed: {new Date(job.timeLog.completedAt).toLocaleTimeString('en-IN',{hour:'2-digit',minute:'2-digit'})}</span>}
                    {job.timeLog.approvedHours > 0 && <span className="text-white font-semibold">Approved: {job.timeLog.approvedHours} hrs</span>}
                    {job.timeLog.totalAmount  > 0 && <span className="text-[#ff2400] font-semibold">Total: ₹{job.timeLog.totalAmount}</span>}
                  </div>
                </div>
              )}

              {/* Action buttons */}
              <div className="flex flex-wrap gap-2 pt-3 border-t border-[#2a2a2a]">

                {/* ── OPEN: Details + Delete ── */}
                {job.status === 'OPEN' && (
                  <>
                    <button
                      onClick={() => setDetailJob(job)}
                      className="btn-secondary text-xs py-2 gap-1.5">
                      <Eye size={13} /> View Details
                    </button>
                    <button
                      onClick={() => setDeleteJob(job)}
                      className="text-xs py-2 px-4 rounded-xl border border-red-500/25 text-red-400
                                 hover:bg-red-500/8 transition-all flex items-center gap-1.5"
                      disabled={!!acting}>
                      <Trash2 size={13} /> Delete Job
                    </button>
                    <div className="flex-1" />
                    <div className="text-xs text-[#3a3a3a] flex items-center gap-1.5 self-center">
                      <span>No worker found yet</span>
                    </div>
                  </>
                )}

                {/* ── REQUEST_SENT: Details + Cancel request ── */}
                {job.status === 'REQUEST_SENT' && (
                  <>
                    <button onClick={() => setDetailJob(job)} className="btn-secondary text-xs py-2 gap-1.5">
                      <Eye size={13} /> View Details
                    </button>
                    <div className="text-xs text-amber-400/70 flex items-center gap-1.5 ml-1">
                      <span>⏳ Waiting for worker response</span>
                    </div>
                  </>
                )}

                {job.status === 'ACCEPTED' && (
                  <button onClick={() => action(job._id, 'confirm-booking', 'Booking confirmed!')}
                    disabled={!!acting} className="btn-primary text-xs py-2">
                    {acting === job._id+'confirm-booking' ? <Loader size={13} className="animate-spin" /> : <CheckCircle size={13} />}
                    Confirm Booking
                  </button>
                )}

                {job.status === 'BOOKING_CONFIRMED' && (
                  <div className="text-xs text-[#6b6b6b] flex items-center gap-1.5 px-3 py-2 bg-[#1a1a1a] rounded-xl border border-[#222]">
                    <AlertCircle size={13} /> Waiting for worker to arrive
                  </div>
                )}

                {job.status === 'ARRIVED' && (
                  <button onClick={() => action(job._id, 'confirm-arrival', 'Arrival confirmed! Work in progress.')}
                    disabled={!!acting} className="btn-primary text-xs py-2">
                    {acting === job._id+'confirm-arrival' ? <Loader size={13} className="animate-spin" /> : <CheckCircle size={13} />}
                    Confirm Arrival
                    <span className="ml-1 text-white/50 text-[10px]">(auto in 30 min)</span>
                  </button>
                )}

                {['ACTIVE','WORK_IN_PROGRESS'].includes(job.status) && job.jobType === 'per_day' && (
                  <button onClick={() => action(job._id, 'day-complete', 'Day logged! Daily pay released.')}
                    disabled={!!acting} className="btn-primary text-xs py-2">
                    {acting === job._id+'day-complete' ? <Loader size={13} className="animate-spin" /> : <IndianRupee size={13} />}
                    Mark Day Complete + Release Pay
                  </button>
                )}

                {job.status === 'WORK_DONE' && job.jobType === 'per_hour' && (
                  <button
                    onClick={() => {
                      const hrs = job.timeLog?.approvedHours || parseFloat(((new Date(job.timeLog?.completedAt)-new Date(job.timeLog?.startedAt))/3600000).toFixed(2))
                      const total = (hrs * job.wage).toFixed(2)
                      if (confirm(`Approve ${hrs} hrs × ₹${job.wage}/hr = ₹${total}?
OK to release payment.`))
                        action(job._id, 'approve-pay', `₹${total} released!`, { approvedHours: hrs })
                    }}
                    disabled={!!acting} className="btn-primary text-xs py-2">
                    {acting === job._id+'approve-pay' ? <Loader size={13} className="animate-spin" /> : <CheckCircle size={13} />}
                    Approve Hours & Release Pay
                  </button>
                )}

                {job.status === 'WORK_DONE' && job.jobType === 'per_day' && (
                  <div className="text-xs text-emerald-400 flex items-center gap-1.5 px-3 py-2 bg-emerald-500/8 rounded-xl border border-emerald-500/20">
                    <CheckCircle size={13} /> All days done — waiting for worker payment confirmations
                  </div>
                )}

                {job.status === 'PAYMENT_PENDING' && (
                  <div className="text-xs text-[#6b6b6b] flex items-center gap-1.5 px-3 py-2 bg-[#1a1a1a] rounded-xl border border-[#222]">
                    <AlertCircle size={13} /> Waiting for worker to confirm payment
                  </div>
                )}
              </div>

              {/* Timeline */}
              {job.timeline?.length > 0 && (
                <div className="mt-4">
                  <JobTimeline timeline={job.timeline} />
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* ── Job Detail Modal ── */}
      {detailJob && <JobDetailModal job={detailJob} onClose={() => setDetailJob(null)} />}

      {/* ── Delete Confirmation Modal ── */}
      {deleteJob && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/75 backdrop-blur-sm" onClick={() => setDeleteJob(null)} />
          <div className="relative w-full max-w-sm bg-[#111] border border-[#222] rounded-2xl p-6 shadow-2xl animate-scale-in">
            <div className="flex items-center gap-3 mb-4">
              <div className="w-10 h-10 rounded-xl bg-red-500/10 border border-red-500/20 flex items-center justify-center shrink-0">
                <Trash2 size={18} className="text-red-400" />
              </div>
              <div>
                <h3 className="font-bold text-white">Delete Job?</h3>
                <p className="text-xs text-[#555] mt-0.5">This cannot be undone</p>
              </div>
            </div>
            <div className="p-3 rounded-xl bg-[#0a0a0a] border border-[#1a1a1a] mb-5">
              <div className="text-sm font-semibold text-white">{deleteJob.title}</div>
              <div className="text-xs text-[#555] mt-0.5">
                {deleteJob.jobType === 'per_hour' ? `₹${deleteJob.wage}/hr` : `₹${deleteJob.wage}/day`}
                {' · '}{deleteJob.address}
              </div>
            </div>
            <div className="flex gap-3">
              <button className="btn-ghost flex-1 justify-center" onClick={() => setDeleteJob(null)}>
                Cancel
              </button>
              <button
                className="flex-1 py-2.5 px-4 rounded-xl bg-red-500/10 border border-red-500/30
                           text-red-400 text-sm font-semibold hover:bg-red-500/20 transition-all
                           flex items-center justify-center gap-2"
                onClick={confirmDelete}
                disabled={!!acting}>
                {acting === deleteJob._id + 'cancel'
                  ? <Loader size={14} className="animate-spin" />
                  : <Trash2 size={14} />}
                Yes, Delete
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

/* ─── History ─── */
function JobHistory() {
  const [jobs, setJobs] = useState([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    api.get('/jobs/employer?status=COMPLETED')
      .then(r => setJobs(r.data.jobs || []))
      .catch(() => toast.error('Failed'))
      .finally(() => setLoading(false))
  }, [])

  if (loading) return <Spinner />
  return (
    <div className="space-y-4 animate-fade-in">
      <h1 className="text-xl font-extrabold text-white">Job History</h1>
      {jobs.length === 0 ? (
        <EmptyState icon={<Clock size={32} />} title="No completed jobs" desc="" />
      ) : (
        <div className="space-y-3">
          {jobs.map(job => (
            <div key={job._id} className="card flex items-center justify-between gap-4">
              <div>
                <div className="font-semibold text-white">{job.title}</div>
                <div className="text-xs text-[#6b6b6b] mt-0.5 flex items-center gap-3">
                  {job.worker && <span>{job.worker.name}</span>}
                  <span className="flex items-center gap-1"><IndianRupee size={11} />₹{job.wage}/day</span>
                  <span>{formatDate(job.updatedAt)}</span>
                </div>
              </div>
              <StatusBadge status={job.status} />
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

/* ─── Profile ─── */
function EmployerProfile() {
  const { user, updateUser } = useAuth()
  const [editing, setEditing] = useState(false)
  const isOrg = user?.employerType === 'organisation'

  const [form, setForm] = useState({
    address:             user?.address             || '',
    state:               user?.state               || '',
    district:            user?.district            || '',
    block:               user?.block               || '',
    pincode:             user?.pincode             || '',
    // Individual editable
    labourCardNumber:    user?.labourCardNumber     || '',
    // Organisation editable
    labourLicenseNumber: user?.labourLicenseNumber  || '',
  })
  const [loading, setLoading]         = useState(false)
  const [honourLogs, setHonourLogs]   = useState([])
  const [logsLoading, setLogsLoading] = useState(true)

  // Geo state
  const [states, setStates]         = useState([])
  const [districts, setDistricts]   = useState([])
  const [blocks, setBlocks]         = useState([])
  const [geoLoading, setGeoLoading] = useState({ states: false, districts: false, blocks: false })

  useEffect(() => {
    api.get('/employer/honour-log')
      .then(r => setHonourLogs(r.data.logs || []))
      .catch(() => { })
      .finally(() => setLogsLoading(false))
  }, [])

  // Load states when editing opens
  useEffect(() => {
    if (!editing) return
    setGeoLoading(p => ({ ...p, states: true }))
    api.get('/geo/states')
      .then(r => setStates(r.data.states || []))
      .finally(() => setGeoLoading(p => ({ ...p, states: false })))
  }, [editing])

  // Load districts when state changes
  useEffect(() => {
    if (!form.state) { setDistricts([]); setBlocks([]); return }
    setGeoLoading(p => ({ ...p, districts: true }))
    setDistricts([]); setBlocks([])
    api.get(`/geo/districts?state=${encodeURIComponent(form.state)}`)
      .then(r => setDistricts(r.data.districts || []))
      .finally(() => setGeoLoading(p => ({ ...p, districts: false })))
  }, [form.state])

  // Load blocks when district changes
  useEffect(() => {
    if (!form.district) { setBlocks([]); return }
    setGeoLoading(p => ({ ...p, blocks: true }))
    setBlocks([])
    api.get(`/geo/blocks?state=${encodeURIComponent(form.state)}&district=${encodeURIComponent(form.district)}`)
      .then(r => setBlocks(r.data.blocks || []))
      .finally(() => setGeoLoading(p => ({ ...p, blocks: false })))
  }, [form.district])

  const setField = (k, v) => {
    setForm(p => {
      const next = { ...p, [k]: v }
      if (k === 'state')    { next.district = ''; next.block = '' }
      if (k === 'district') { next.block = '' }
      return next
    })
  }

  const save = async () => {
    setLoading(true)
    try {
      const res = await api.put('/employer/profile', form)
      updateUser(res.data.employer)
      toast.success('Profile updated')
      setEditing(false)
    } catch { toast.error('Update failed') }
    finally { setLoading(false) }
  }

  const formatDate = (d) => {
    if (!d) return '—'
    return new Date(d).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
  }

  // Locked fields differ by type
  const lockedFields = isOrg
    ? [
        ['Organisation Name',   user?.name              || '—'],
        ['Establishment Date',  formatDate(user?.establishmentDate)],
        ['GST Number',          user?.gstNumber          || 'Not provided'],
      ]
    : [
        ['Full Name',           user?.name              || '—'],
        ["Father's Name",       user?.fatherName         || '—'],
        ['Gender',              user?.gender             || '—'],
        ['Date of Birth',       formatDate(user?.dob)],
      ]

  return (
    <div className="space-y-6 animate-fade-in w-full">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-extrabold text-white">My Profile</h1>
        {!editing && <button className="btn-secondary text-xs" onClick={() => setEditing(true)}>Edit</button>}
      </div>

      <div className="card">
        <div className="flex items-center gap-4 mb-6">
          <div className="w-16 h-16 bg-[#ff2400]/10 border border-[#ff2400]/20 rounded-2xl flex items-center justify-center text-[#ff2400] text-2xl font-bold">
            {user?.name?.[0]?.toUpperCase()}
          </div>
          <div>
            <div className="font-bold text-xl text-white">{user?.name}</div>
            <div className="text-sm text-[#6b6b6b]">+91 {user?.mobile}</div>
            <div className="text-xs text-[#ff2400] mt-0.5 capitalize">{user?.employerType || 'individual'} employer</div>
            <HonourBadge score={user?.honourScore} small />
          </div>
        </div>

        {editing ? (
          <div className="space-y-3">

            {/* ── Locked identity fields ── */}
            <div className="p-3 bg-[#1a1a1a] border border-[#2a2a2a] rounded-xl space-y-2.5">
              <p className="text-xs text-[#4a4a4a] flex items-center gap-1.5">
                🔒 <span>These fields cannot be changed after registration</span>
              </p>
              {lockedFields.map(([k, v]) => (
                <div key={k} className="flex justify-between text-sm">
                  <span className="text-[#4a4a4a]">{k}</span>
                  <span className="text-[#6b6b6b] capitalize">{v}</span>
                </div>
              ))}
            </div>

            {/* ── Editable fields ── */}
            <div>
              <label className="label">Address</label>
              <textarea className="input resize-none min-h-[70px]" value={form.address}
                onChange={e => setField('address', e.target.value)} />
            </div>

            {/* State */}
            <div>
              <label className="label">State</label>
              <div className="relative">
                <select className="input bg-[#141414]" value={form.state}
                  onChange={e => setField('state', e.target.value)} disabled={geoLoading.states}>
                  <option value="">{geoLoading.states ? 'Loading...' : 'Select state'}</option>
                  {states.map(s => <option key={s} value={s}>{s}</option>)}
                </select>
                {geoLoading.states && <span className="absolute right-3 top-3 text-[#ff2400] text-xs animate-spin">⟳</span>}
              </div>
            </div>

            {/* District + Block */}
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="label">District</label>
                <select className="input bg-[#141414]" value={form.district}
                  onChange={e => setField('district', e.target.value)} disabled={!form.state || geoLoading.districts}>
                  <option value="">{geoLoading.districts ? 'Loading...' : form.state ? 'Select district' : 'Select state first'}</option>
                  {districts.map(d => <option key={d} value={d}>{d}</option>)}
                </select>
              </div>
              <div>
                <label className="label">Block</label>
                <select className="input bg-[#141414]" value={form.block}
                  onChange={e => setField('block', e.target.value)} disabled={!form.district || geoLoading.blocks}>
                  <option value="">{geoLoading.blocks ? 'Loading...' : form.district ? 'Select block' : 'Select district first'}</option>
                  {blocks.map(b => <option key={b} value={b}>{b}</option>)}
                </select>
              </div>
            </div>

            <div>
              <label className="label">Pincode</label>
              <input className="input" maxLength={6} value={form.pincode}
                onChange={e => setField('pincode', e.target.value.replace(/\D/g, ''))} />
            </div>

            {/* Labour card — individual only */}
            {!isOrg && (
              <div>
                <label className="label">Labour Card Number <span className="text-[#3a3a3a] text-xs">(optional)</span></label>
                <input className="input" placeholder="Government-issued labour card (if any)"
                  value={form.labourCardNumber}
                  onChange={e => setField('labourCardNumber', e.target.value)} />
              </div>
            )}

            {/* Labour license — organisation only */}
            {isOrg && (
              <div>
                <label className="label">Labour License Number <span className="text-[#3a3a3a] text-xs">(optional)</span></label>
                <input className="input" placeholder="Govt issued labour license (if any)"
                  value={form.labourLicenseNumber}
                  onChange={e => setField('labourLicenseNumber', e.target.value)} />
              </div>
            )}

            <div className="flex gap-2 pt-2">
              <button className="btn-primary" onClick={save} disabled={loading}>{loading ? 'Saving...' : 'Save'}</button>
              <button className="btn-ghost" onClick={() => setEditing(false)}>Cancel</button>
            </div>
          </div>
        ) : (
          <div className="space-y-3 text-sm">
            {[
              ['Type',          isOrg ? 'Organisation' : 'Individual'],
              ['Category',      user?.employerCategoryName || '—'],
              ['Subcategory',   user?.employerSubcategory  || '—'],
              ...(isOrg ? [
                ['Org Name',          user?.name                  || '—'],
                ['Establishment Date',formatDate(user?.establishmentDate)],
                ['GST Number',        user?.gstNumber              || 'Not provided'],
                ['Labour License',    user?.labourLicenseNumber    || 'Not provided'],
              ] : [
                ['Full Name',         user?.name                  || '—'],
                ["Father's Name",     user?.fatherName             || '—'],
                ['Gender',            user?.gender                 || '—'],
                ['Date of Birth',     formatDate(user?.dob)],
                ['Labour Card',       user?.labourCardNumber       || 'Not provided'],
              ]),
              ['Address',       user?.address  || '—'],
              ['State',         user?.state    || '—'],
              ['District',      user?.district || '—'],
              ['Block',         user?.block    || '—'],
              ['Pincode',       user?.pincode  || '—'],
              ['Completed Jobs',user?.completedJobs || 0],
              ['Member Since',  formatDate(user?.createdAt)],
            ].map(([k, v]) => (
              <div key={k} className="flex justify-between gap-4 py-2 border-b border-[#2a2a2a] last:border-0">
                <span className="text-[#6b6b6b]">{k}</span>
                <span className="text-white font-medium text-right capitalize">{v}</span>
              </div>
            ))}
          </div>
        )}
      </div>
      {/* ── Honour Score History ── */}
      <div className="card">
        <h2 className="font-bold text-white mb-4 flex items-center gap-2">
          <Star size={16} className="text-[#ff2400]" /> Honour Score History
        </h2>
        {logsLoading ? (
          <div className="flex justify-center py-6"><div className="w-6 h-6 border-2 border-[#ff2400] border-t-transparent rounded-full animate-spin" /></div>
        ) : honourLogs.length === 0 ? (
          <div className="text-center py-6 text-[#4a4a4a] text-sm">No score changes yet</div>
        ) : (
          <div className="space-y-2">
            {honourLogs.map(log => (
              <div key={log._id} className="flex items-center justify-between py-2.5 border-b border-[#1e1e1e] last:border-0">
                <div className="flex items-center gap-3">
                  <span className={`text-sm font-bold w-10 text-right ${log.change > 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                    {log.change > 0 ? '+' : ''}{log.change}
                  </span>
                  <div>
                    <div className="text-sm text-[#a3a3a3]">{log.reason}</div>
                    <div className="text-xs text-[#4a4a4a]">{formatDate(log.createdAt)}</div>
                  </div>
                </div>
                <span className="text-xs text-[#6b6b6b] font-mono">{log.newScore}/100</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

/* ─── Notifications ─── */
function Notifications() {
  const [notifications, setNotifications] = useState([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    api.get('/notifications').then(r => {
      setNotifications(r.data.notifications || [])
      api.patch('/notifications/mark-read').catch(() => { })
    }).catch(() => toast.error('Failed')).finally(() => setLoading(false))
  }, [])

  if (loading) return <Spinner />
  return (
    <div className="space-y-4 animate-fade-in">
      <h1 className="text-xl font-extrabold text-white">Notifications</h1>
      {notifications.length === 0 ? (
        <EmptyState icon={<Bell size={32} />} title="No notifications" desc="You're all caught up!" />
      ) : (
        <div className="space-y-2">
          {notifications.map(n => (
            <div key={n._id} className={`card py-3.5 px-4 ${!n.isRead ? 'border-brand-200 bg-brand-50/30' : ''}`}>
              <div className="flex items-start gap-3">
                <div className={`w-2 h-2 rounded-full mt-2 shrink-0 ${!n.isRead ? 'bg-brand-500' : 'bg-slate-300'}`} />
                <div>
                  <div className="font-semibold text-sm text-white">{n.title}</div>
                  <div className="text-sm text-[#6b6b6b] mt-0.5">{n.message}</div>
                  <div className="text-xs text-[#4a4a4a] mt-1">{timeAgo(n.createdAt)}</div>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

export default function EmployerDashboard() {
  return (
    <DashboardLayout navItems={NAV} role="employer">
      <Routes>
        <Route index element={<Overview />} />
        <Route path="create-job" element={<CreateJob />} />
        <Route path="workers" element={<FindWorkers />} />
        <Route path="active-jobs" element={<ActiveJobs />} />
        <Route path="history" element={<JobHistory />} />
        <Route path="profile" element={<EmployerProfile />} />
        <Route path="notifications" element={<Notifications />} />
        <Route path="disputes"      element={<DisputeCenter />} />
      </Routes>
    </DashboardLayout>
  )
}
