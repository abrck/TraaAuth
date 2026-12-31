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
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'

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
  blockVm: boolean
  blockDebugger: boolean
  requireAttestation: boolean
  attestationAction: 'disconnect' | 'degrade'
  attestSecret: string
  attestDigests: string
  attestProbes: string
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

export function SecuritySection({
  form,
  onChange
}: {
  form: SoftwarePolicyFormState
  onChange: <K extends keyof SoftwarePolicyFormState>(
    key: K,
    value: SoftwarePolicyFormState[K]
  ) => void
}) {
  const showAttestAction = form.blockDebugger || form.requireAttestation

  return (
    <div className="flex flex-col gap-5">
      <h2 className="text-sm font-semibold">安全防护</h2>

      <div className="flex flex-col divide-y">
        <label
          htmlFor="sw-block-vm"
          className="flex cursor-pointer items-center justify-between gap-4 py-2.5 text-sm first:pt-0"
        >
          <span>拦截虚拟机 / 沙箱环境</span>
          <Switch
            id="sw-block-vm"
            checked={form.blockVm}
            onCheckedChange={(v) => onChange('blockVm', Boolean(v))}
          />
        </label>
        <label
          htmlFor="sw-block-debugger"
          className="flex cursor-pointer items-center justify-between gap-4 py-2.5 text-sm"
        >
          <span>拦截调试器 / Hook 注入</span>
          <Switch
            id="sw-block-debugger"
            checked={form.blockDebugger}
            onCheckedChange={(v) => onChange('blockDebugger', Boolean(v))}
          />
        </label>
        <label
          htmlFor="sw-require-attest"
          className="flex cursor-pointer items-center justify-between gap-4 py-2.5 text-sm last:pb-0"
        >
          <span>强制心跳完整性校验</span>
          <Switch
            id="sw-require-attest"
            checked={form.requireAttestation}
            onCheckedChange={(v) => onChange('requireAttestation', Boolean(v))}
          />
        </label>
      </div>

      <Separator />

      <FieldGroup className="gap-4">
        <div className={`grid grid-cols-1 gap-4 ${showAttestAction ? 'sm:grid-cols-2' : ''}`}>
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
          {showAttestAction && (
            <Field>
              <FieldLabel htmlFor="sw-attest-action">异常处置方式</FieldLabel>
              <Select
                value={form.attestationAction}
                onValueChange={(v) =>
                  onChange('attestationAction', v === 'degrade' ? 'degrade' : 'disconnect')
                }
              >
                <SelectTrigger id="sw-attest-action" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  <SelectGroup>
                    <SelectItem value="disconnect">立即断连</SelectItem>
                    <SelectItem value="degrade">静默标脏降级</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Field>
          )}
        </div>

        {form.requireAttestation && (
          <>
            <Field>
              <FieldLabel htmlFor="sw-attest-secret">完整性校验密钥</FieldLabel>
              <Input
                id="sw-attest-secret"
                className="font-mono text-xs"
                value={form.attestSecret}
                onChange={(e) => onChange('attestSecret', e.target.value)}
                placeholder="必填"
              />
            </Field>

            <Field>
              <FieldLabel htmlFor="sw-attest-digests">客户端摘要白名单</FieldLabel>
              <Textarea
                id="sw-attest-digests"
                rows={2}
                className="font-mono text-xs"
                value={form.attestDigests}
                onChange={(e) => onChange('attestDigests', e.target.value)}
                placeholder="每行一项，最多 8 项"
              />
            </Field>

            <Field>
              <FieldLabel htmlFor="sw-attest-probes">随机区间抽检表</FieldLabel>
              <Textarea
                id="sw-attest-probes"
                rows={2}
                className="font-mono text-xs"
                value={form.attestProbes}
                onChange={(e) => onChange('attestProbes', e.target.value)}
                placeholder="每行 offset:length:digest，最多 32 项"
              />
            </Field>
          </>
        )}
      </FieldGroup>
    </div>
  )
}
