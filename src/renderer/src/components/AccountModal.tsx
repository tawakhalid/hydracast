import { useEffect, useState } from 'react'
import { motion } from 'framer-motion'
import type { Pack } from '@shared/pack'
import type { AccountState, LibraryPack } from '@shared/site'
import { CloseIcon, ImportIcon, RefreshIcon } from '../icons'

interface Props {
  account: AccountState
  onClose: () => void
  /** A library pack has been fetched: its scenes, and where its files are kept. */
  onInstall: (pack: Pack, paths: Record<string, string>) => void
  onToast: (text: string, kind?: 'ok' | 'err') => void
}

const megabytes = (bytes: number): string =>
  bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`

function ago(ms: number): string {
  const minutes = Math.round((Date.now() - ms) / 60000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.round(minutes / 60)
  return hours < 24 ? `${hours} h ago` : `${Math.round(hours / 24)} d ago`
}

/**
 * The Hydracast account: signing in, how the backup of scenes is doing, and
 * the packs the account owns.
 */
export default function AccountModal({ account, onClose, onInstall, onToast }: Props) {
  const [packs, setPacks] = useState<LibraryPack[] | null>(null)
  const [loadError, setLoadError] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [starting, setStarting] = useState(false)
  const signedIn = !!account.user

  const loadLibrary = (): void => {
    setPacks(null)
    void window.hydracast.getLibrary().then((result) => {
      setPacks(result.packs)
      setLoadError(result.error)
    })
  }

  useEffect(() => {
    if (signedIn) loadLibrary()
    else setPacks(null)
  }, [signedIn])

  const signIn = async (): Promise<void> => {
    setStarting(true)
    const result = await window.hydracast.signInAccount()
    setStarting(false)
    if (result.error) onToast(result.error, 'err')
  }

  const install = async (pack: LibraryPack): Promise<void> => {
    setBusy(pack.id)
    try {
      const result = await window.hydracast.installLibraryPack(pack.id)
      if (result.error || !result.pack) {
        onToast(result.error || 'This pack could not be added', 'err')
        return
      }
      onInstall(result.pack, result.paths)
    } finally {
      setBusy(null)
    }
  }

  const backup =
    account.sync === 'saved'
      ? account.syncedAt
        ? `Scenes backed up to your account ${ago(account.syncedAt)}.`
        : 'Scenes are backed up to your account as you change them.'
      : account.sync === 'saving'
        ? 'Backing up your scenes...'
        : account.sync === 'retrying'
          ? account.error || 'Backup did not go through - trying again.'
          : ''

  return (
    <motion.div
      className="overlay"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <motion.div
        className="modal pack-modal"
        initial={{ opacity: 0, y: 24, scale: 0.97 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 14, scale: 0.98 }}
        transition={{ type: 'spring', stiffness: 320, damping: 30 }}
      >
        <div className="modal-head">
          <h2>{signedIn ? account.user!.name : 'Hydracast account'}</h2>
          <div className="spacer" />
          <button className="btn icon ghost" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>

        <div className="modal-body">
          {!signedIn && !account.linking && (
            <div className="account-intro">
              <p>
                Sign in to keep your scenes backed up to your account, and to use the packs you have
                bought on this PC.
              </p>
              <button className="btn primary" disabled={starting} onClick={() => void signIn()}>
                {starting ? 'Starting...' : 'Sign in'}
              </button>
              <button className="btn ghost" onClick={() => void window.hydracast.openExternal(`${account.siteUrl}/signin`)}>
                Create an account
              </button>
              {account.error && <div className="hint">{account.error}</div>}
            </div>
          )}

          {account.linking && (
            <div className="account-intro">
              <p>Your browser has opened. Check that it shows this code, then confirm there.</p>
              <div className="account-code">{account.linking.code}</div>
              <button className="btn ghost" onClick={() => void window.hydracast.openExternal(account.linking!.verifyUrl)}>
                Open the page again
              </button>
              <button className="btn ghost" onClick={() => window.hydracast.cancelAccountSignIn()}>
                Cancel
              </button>
              <div className="hint">Waiting for you to confirm...</div>
            </div>
          )}

          {signedIn && (
            <>
              <div className={`account-sync ${account.sync}`}>{backup}</div>
              <div className="section-label" style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 16 }}>
                Library
                <button className="btn icon sm ghost" title="Refresh" onClick={loadLibrary} style={{ marginLeft: 'auto' }}>
                  <RefreshIcon size={13} />
                </button>
              </div>
              {packs === null ? (
                <div className="hint">Loading your library...</div>
              ) : loadError ? (
                <div className="hint">{loadError}</div>
              ) : packs.length === 0 ? (
                <div className="hint">Nothing here yet. Packs you buy or publish appear in this list.</div>
              ) : (
                <div className="file-list" style={{ maxHeight: 300 }}>
                  {packs.map((pack) => (
                    <div key={pack.id} className="file-row account-pack" title={pack.description}>
                      <span>
                        <b>{pack.name}</b>
                        <span className="hint">
                          {' '}
                          {pack.mine ? 'yours' : `by ${pack.creator}`} - {megabytes(pack.bytes)}
                        </span>
                      </span>
                      <button className="btn sm" disabled={busy !== null} onClick={() => void install(pack)}>
                        <ImportIcon size={13} />
                        {busy === pack.id ? 'Adding...' : 'Add to my scenes'}
                      </button>
                    </div>
                  ))}
                </div>
              )}
              <div className="hint" style={{ marginTop: 12 }}>
                Packs from your library stay tied to your account. They work offline for a week at a time
                and cannot be exported.
              </div>
            </>
          )}
        </div>

        <div className="modal-foot">
          <button className="btn ghost" onClick={() => void window.hydracast.openExternal(`${account.siteUrl}/packs`)}>
            Browse packs
          </button>
          <div className="spacer" />
          {signedIn && (
            <button
              className="btn ghost"
              onClick={() => void window.hydracast.signOutAccount()}
              title="Purchased packs stop working on this PC until you sign in again"
            >
              Sign out
            </button>
          )}
          <button className="btn" onClick={onClose}>
            Close
          </button>
        </div>
      </motion.div>
    </motion.div>
  )
}
