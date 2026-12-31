import {
  Field,
  FieldGroup,
  FieldLabel
} from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { Separator } from '@/components/ui/separator'

export interface SoftwarePolicyFormState {
  name: string
  description: string
  registerPolicy: 'open' | 'disabled' | 'require_key'
  verifyInterval: string
  sessionTimeout: string
  unbindPolicy: 'clear' | 'reset' | 'add' | 'subtract'
  unbindHours: string
  unbindCooldownHours: string
  fuzzyDeviceThreshold: string
  maxAuthFailures: string
  authLockSeconds: string
}

export function PolicySection({
  form,
  defaults,
  defaultsError,
  onChange
}: {
  form: SoftwarePolicyFormState
  defaults: { verify_interval?: number; session_timeout?: number } | null
  defaultsError: string | null
  onChange: <K extends keyof SoftwarePolicyFormState>(
    key: K,
    value: SoftwarePolicyFormState[K]
  ) => void
}) {
  let defaultHint = ''
  if (defaultsError) defaultHint = defaultsError
  else if (defaults) {
    defaultHint = `默认 ${defaults.verify_interval ?? '—'}s / ${defaults.session_timeout ?? '—'}s`
  }

  const showUnbindHours = form.unbindPolicy === 'add' || form.unbindPolicy === 'subtract'

  return (
    <div className="flex flex-col gap-5">
      <div className="flex items-baseline justify-between gap-2 pr-10">
        <h2 className="text-sm font-semibold">认证与策略</h2>
        {defaultHint && (
          <span className="font-mono text-xs text-muted-foreground tabular-nums">
            {defaultHint}
          </span>
        )}
      </div>

      <FieldGroup className="gap-4">
        <Field>
          <FieldLabel htmlFor="sw-register-policy">账号注册策略</FieldLabel>
          <Select
            value={form.registerPolicy}
            onValueChange={(v) =>
              onChange('registerPolicy', v as SoftwarePolicyFormState['registerPolicy'])
            }
          >
            <SelectTrigger id="sw-register-policy" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper">
              <SelectGroup>
                <SelectItem value="open">开放注册</SelectItem>
                <SelectItem value="require_key">需凭卡密注册</SelectItem>
                <SelectItem value="disabled">禁止自助注册</SelectItem>
              </SelectGroup>
            </SelectContent>
          </Select>
        </Field>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Field>
            <FieldLabel htmlFor="sw-verify-interval">验证间隔（秒）</FieldLabel>
            <Input
              id="sw-verify-interval"
              type="number"
              className="font-mono tabular-nums"
              value={form.verifyInterval}
              onChange={(e) => onChange('verifyInterval', e.target.value)}
              placeholder={defaults?.verify_interval ? String(defaults.verify_interval) : ''}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="sw-session-timeout">会话有效期（秒）</FieldLabel>
            <Input
              id="sw-session-timeout"
              type="number"
              className="font-mono tabular-nums"
              value={form.sessionTimeout}
              onChange={(e) => onChange('sessionTimeout', e.target.value)}
              placeholder={defaults?.session_timeout ? String(defaults.session_timeout) : ''}
            />
          </Field>
        </div>
      </FieldGroup>

      <Separator />

      <div className="flex flex-col gap-4">
        <h3 className="text-xs font-medium text-muted-foreground">设备指纹与防爆破</h3>
        <FieldGroup className="gap-4">
          <Field>
            <FieldLabel htmlFor="sw-fuzzy-threshold">模糊指纹阈值（0.5–1.0）</FieldLabel>
            <Input
              id="sw-fuzzy-threshold"
              type="number"
              step="0.05"
              min={0.5}
              max={1}
              className="font-mono tabular-nums"
              value={form.fuzzyDeviceThreshold}
              onChange={(e) => onChange('fuzzyDeviceThreshold', e.target.value)}
              placeholder="0.7"
            />
          </Field>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="sw-max-auth-failures">单 IP 失败上限</FieldLabel>
              <Input
                id="sw-max-auth-failures"
                type="number"
                min={0}
                max={1000}
                className="font-mono tabular-nums"
                value={form.maxAuthFailures}
                onChange={(e) => onChange('maxAuthFailures', e.target.value)}
                placeholder="15（0 表示不限）"
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="sw-auth-lock-seconds">失败冷却时长（秒）</FieldLabel>
              <Input
                id="sw-auth-lock-seconds"
                type="number"
                min={10}
                max={86400}
                className="font-mono tabular-nums"
                value={form.authLockSeconds}
                onChange={(e) => onChange('authLockSeconds', e.target.value)}
                placeholder="300"
              />
            </Field>
          </div>
        </FieldGroup>
      </div>

      <Separator />

      <div className="flex flex-col gap-4">
        <h3 className="text-xs font-medium text-muted-foreground">自助解绑</h3>
        <FieldGroup className="gap-4">
          <div className={`grid grid-cols-1 gap-4 ${showUnbindHours ? 'sm:grid-cols-2' : ''}`}>
            <Field>
              <FieldLabel htmlFor="sw-unbind-policy">解绑策略</FieldLabel>
              <Select
                value={form.unbindPolicy}
                onValueChange={(v) =>
                  onChange('unbindPolicy', v as SoftwarePolicyFormState['unbindPolicy'])
                }
              >
                <SelectTrigger id="sw-unbind-policy" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  <SelectGroup>
                    <SelectItem value="clear">保持有效期</SelectItem>
                    <SelectItem value="reset">重置为未激活</SelectItem>
                    <SelectItem value="add">增加时长</SelectItem>
                    <SelectItem value="subtract">扣减时长</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>
            {showUnbindHours && (
              <Field>
                <FieldLabel htmlFor="sw-unbind-hours">调整时长（小时）</FieldLabel>
                <Input
                  id="sw-unbind-hours"
                  type="number"
                  className="font-mono tabular-nums"
                  value={form.unbindHours}
                  onChange={(e) => onChange('unbindHours', e.target.value)}
                  placeholder="1"
                />
              </Field>
            )}
          </div>

          <Field>
            <FieldLabel htmlFor="sw-unbind-cooldown">换绑冷却（小时）</FieldLabel>
            <Input
              id="sw-unbind-cooldown"
              type="number"
              min={0}
              max={8760}
              className="font-mono tabular-nums"
              value={form.unbindCooldownHours}
              onChange={(e) => onChange('unbindCooldownHours', e.target.value)}
              placeholder="0 表示不限"
            />
          </Field>
        </FieldGroup>
      </div>
    </div>
  )
}
