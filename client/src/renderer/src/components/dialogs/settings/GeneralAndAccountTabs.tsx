import React, { useState } from 'react'
import { KeyRound, LogOut, Monitor, Moon, Sun } from 'lucide-react'
import { toast } from 'sonner'
import { useShallow } from 'zustand/react/shallow'
import logoUrl from '@assets/traaauth.svg'
import { Avatar, AvatarFallback } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Field,
  FieldContent,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldTitle
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import {
  Item,
  ItemActions,
  ItemContent,
  ItemMedia,
  ItemTitle
} from '@/components/ui/item'
import { Separator } from '@/components/ui/separator'
import { Spinner } from '@/components/ui/spinner'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import {
  changeMyPassword,
  getApiErrorMessage,
  hasSavedCredentialFor,
  saveSystemBrand
} from '@/lib/api'
import { saveAccountCredentials } from '@/lib/accountAuth'
import { isOwnerUser, useAppStore } from '@/store/useAppStore'
import type { ThemePreference } from '@shared/types'

const THEME_OPTIONS: Array<{ value: ThemePreference; label: string; icon: React.ReactNode }> = [
  { value: 'system', label: '跟随系统', icon: <Monitor /> },
  { value: 'light', label: '浅色', icon: <Sun /> },
  { value: 'dark', label: '深色', icon: <Moon /> }
]

export function GeneralTab() {
  const { brand, currentUser, preferences, getCallOptions, setBrand, updatePreferences } =
    useAppStore(
      useShallow((s) => ({
        brand: s.brand,
        currentUser: s.currentUser,
        preferences: s.preferences,
        getCallOptions: s.getCallOptions,
        setBrand: s.setBrand,
        updatePreferences: s.updatePreferences
      }))
    )
  const owner = isOwnerUser(currentUser)
  const [brandInput, setBrandInput] = useState(brand || 'TraaAuth')
  const [savingBrand, setSavingBrand] = useState(false)
  const [brandError, setBrandError] = useState<string | null>(null)

  const handleSaveBrand = async (e: React.FormEvent) => {
    e.preventDefault()
    const trimmed = brandInput.trim()
    if (!trimmed) {
      setBrandError('请填写品牌名称')
      return
    }
    setSavingBrand(true)
    setBrandError(null)
    try {
      const res = await saveSystemBrand(getCallOptions(), trimmed)
      setBrand(res.brand)
      setBrandInput(res.brand)
      toast.success('品牌名称已更新')
    } catch (err) {
      setBrandError(getApiErrorMessage(err, '保存失败'))
    } finally {
      setSavingBrand(false)
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <h2 className="text-sm font-semibold">通用</h2>

      <Item variant="outline">
        <ItemContent>
          <Field orientation="horizontal">
            <FieldContent>
              <FieldTitle id="theme-setting-label">颜色主题</FieldTitle>
            </FieldContent>
            <ToggleGroup
              type="single"
              variant="outline"
              size="sm"
              aria-labelledby="theme-setting-label"
              value={preferences.theme}
              onValueChange={(value) => {
                if (value === 'system' || value === 'light' || value === 'dark') {
                  void updatePreferences({ theme: value })
                }
              }}
            >
              {THEME_OPTIONS.map((opt) => (
                <ToggleGroupItem key={opt.value} value={opt.value} className="gap-1.5 text-xs">
                  {opt.icon}
                  {opt.label}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </Field>
        </ItemContent>
      </Item>

      {owner && (
        <Item variant="outline">
          <ItemContent>
            <form onSubmit={handleSaveBrand} className="flex flex-col gap-3">
              <Field data-invalid={Boolean(brandError)}>
                <FieldLabel htmlFor="sys-brand">服务器品牌名称</FieldLabel>
                <div className="flex items-center gap-2">
                  <Input
                    id="sys-brand"
                    value={brandInput}
                    onChange={(e) => {
                      setBrandInput(e.target.value)
                      setBrandError(null)
                    }}
                    className="max-w-xs text-sm"
                  />
                  <Button
                    type="submit"
                    size="sm"
                    disabled={savingBrand || brandInput.trim() === (brand || 'TraaAuth')}
                  >
                    {savingBrand && <Spinner data-icon="inline-start" />}
                    保存
                  </Button>
                </div>
                {brandError && <FieldError>{brandError}</FieldError>}
              </Field>
            </form>
          </ItemContent>
        </Item>
      )}
    </div>
  )
}

export function AccountTab({ onRequestDisconnect }: { onRequestDisconnect: () => void }) {
  const {
    isWebMode,
    serverUrl,
    currentUser,
    savedCredentialKeys,
    canRememberCreds,
    getCallOptions,
    closeSettings
  } = useAppStore(
    useShallow((s) => ({
      isWebMode: s.isWebMode,
      serverUrl: s.serverUrl,
      currentUser: s.currentUser,
      savedCredentialKeys: s.savedCredentialKeys,
      canRememberCreds: s.canRememberCreds,
      getCallOptions: s.getCallOptions,
      closeSettings: s.closeSettings
    }))
  )
  const [curPwd, setCurPwd] = useState('')
  const [nextPwd, setNextPwd] = useState('')
  const [confirmPwd, setConfirmPwd] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const handleChangePwd = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!curPwd || !nextPwd) {
      setError('请填写当前密码和新密码')
      return
    }
    if (nextPwd !== confirmPwd) {
      setError('两次输入的新密码不一致')
      return
    }
    setSaving(true)
    setError(null)
    try {
      await changeMyPassword(getCallOptions(), curPwd, nextPwd)
      if (
        !isWebMode &&
        canRememberCreds &&
        serverUrl &&
        currentUser?.username &&
        hasSavedCredentialFor(savedCredentialKeys, serverUrl, currentUser.username)
      ) {
        await saveAccountCredentials(serverUrl, {
          username: currentUser.username,
          password: nextPwd
        })
      }
      toast.success('密码已修改')
      setCurPwd('')
      setNextPwd('')
      setConfirmPwd('')
    } catch (err) {
      setError(getApiErrorMessage(err, '修改失败'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center justify-between gap-3 pr-10">
        <h2 className="text-sm font-semibold">我的账户</h2>
        <Button
          size="xs"
          variant="destructive"
          onClick={() => {
            closeSettings()
            onRequestDisconnect()
          }}
        >
          <LogOut data-icon="inline-start" />
          退出登录
        </Button>
      </div>

      <Item variant="outline">
        <ItemMedia>
          <Avatar>
            <AvatarFallback>{(currentUser?.username || 'A').charAt(0).toUpperCase()}</AvatarFallback>
          </Avatar>
        </ItemMedia>
        <ItemContent>
          <ItemTitle>{currentUser?.username || '—'}</ItemTitle>
        </ItemContent>
        <ItemActions>
          <Badge variant={currentUser?.role === 'owner' ? 'default' : 'secondary'}>
            {currentUser?.role === 'owner' ? 'Owner' : 'Member'}
          </Badge>
        </ItemActions>
      </Item>

      <Separator />

      <form onSubmit={handleChangePwd} className="max-w-sm">
        <FieldGroup className="gap-4">
          <div className="flex items-center gap-1.5 text-sm font-medium">
            <KeyRound className="size-4 text-muted-foreground" />
            修改登录密码
          </div>
          <Field data-invalid={Boolean(error) || undefined}>
            <FieldLabel htmlFor="acc-cur-pwd">当前密码</FieldLabel>
            <Input
              id="acc-cur-pwd"
              type="password"
              aria-invalid={Boolean(error) || undefined}
              value={curPwd}
              onChange={(e) => {
                setCurPwd(e.target.value)
                setError(null)
              }}
            />
          </Field>
          <Field data-invalid={Boolean(error) || undefined}>
            <FieldLabel htmlFor="acc-next-pwd">新密码</FieldLabel>
            <Input
              id="acc-next-pwd"
              type="password"
              aria-invalid={Boolean(error) || undefined}
              value={nextPwd}
              onChange={(e) => {
                setNextPwd(e.target.value)
                setError(null)
              }}
            />
          </Field>
          <Field data-invalid={Boolean(error) || undefined}>
            <FieldLabel htmlFor="acc-confirm-pwd">确认新密码</FieldLabel>
            <Input
              id="acc-confirm-pwd"
              type="password"
              aria-invalid={Boolean(error) || undefined}
              value={confirmPwd}
              onChange={(e) => {
                setConfirmPwd(e.target.value)
                setError(null)
              }}
            />
            {error && <FieldError>{error}</FieldError>}
          </Field>
          <div>
            <Button type="submit" size="sm" disabled={saving}>
              {saving && <Spinner data-icon="inline-start" />}
              更新密码
            </Button>
          </div>
        </FieldGroup>
      </form>
    </div>
  )
}

export function AboutTab() {
  const { brand, appVersion, serverDisplayName, serverUrl, currentUser } = useAppStore(
    useShallow((s) => ({
      brand: s.brand,
      appVersion: s.appVersion,
      serverDisplayName: s.serverDisplayName,
      serverUrl: s.serverUrl,
      currentUser: s.currentUser
    }))
  )
  const rows: Array<[string, string]> = [
    ['当前服务器', serverDisplayName || serverUrl || '同源服务'],
    ...(serverUrl ? ([['管理地址', serverUrl]] as Array<[string, string]>) : []),
    ['当前账户', currentUser?.username || '—'],
    ['协议版本', 'traaauth/2']
  ]
  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center gap-3">
        <img src={logoUrl} alt="" className="size-10" />
        <div className="flex items-baseline gap-2">
          <h2 className="text-base font-semibold">{brand || 'TraaAuth'}</h2>
          <span className="font-mono text-xs text-muted-foreground">v{appVersion}</span>
        </div>
      </div>

      <div className="flex flex-col divide-y rounded-lg border text-xs">
        {rows.map(([k, v]) => (
          <div key={k} className="flex items-center justify-between gap-4 px-4 py-3">
            <span className="text-muted-foreground">{k}</span>
            <span className="truncate font-mono">{v}</span>
          </div>
        ))}
      </div>
    </div>
  )
}
