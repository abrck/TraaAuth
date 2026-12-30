import React from 'react'
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
  FieldTitle,
  Input,
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Separator,
  Switch,
  Textarea
} from '@traa/ui'
import type { AuthMode } from '../lib/format'

export interface PolicyFormState {
  name: string
  description: string
  authMode: AuthMode
  registerPolicy: 'open' | 'disabled' | 'require_key'
  verifyInterval: string
  sessionTimeout: string
  unbindPolicy: string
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

const AUTH_MODE_DESC: Record<AuthMode, string> = {
  key: '用户直接输入卡密激活并登录，侧栏不展示用户管理',
  password: '用户通过账号密码登录，凭名下归属卡密获得授权',
  mixed: '同时支持卡密登录与账号密码登录'
}

export function SettingsPolicyForm({
  form,
  defaults,
  defaultsError,
  section = 'all',
  onChange
}: {
  form: PolicyFormState
  defaults: { verify_interval?: number; session_timeout?: number } | null
  defaultsError: string | null
  section?: 'all' | 'general' | 'security'
  onChange: <K extends keyof PolicyFormState>(key: K, value: PolicyFormState[K]) => void
}) {
  let defaultHint = '修改策略会断开当前在线会话'
  if (defaultsError) defaultHint = defaultsError
  else if (defaults) {
    defaultHint = `默认：${defaults.verify_interval ?? '—'}s / ${defaults.session_timeout ?? '—'}s`
  }

  const showPasswordOptions = form.authMode === 'password' || form.authMode === 'mixed'
  const showGeneral = section === 'all' || section === 'general'
  const showSecurity = section === 'all' || section === 'security'

  return (
    <>
      {showGeneral && (
        <>
          <FieldSet>
        <FieldLegend variant="label" className="text-xs font-medium text-muted-foreground">
          基本信息
        </FieldLegend>
        <FieldGroup>
          <Field orientation="responsive">
            <FieldLabel htmlFor="sw-name">软件名称</FieldLabel>
            <Input
              id="sw-name"
              value={form.name}
              onChange={(e) => onChange('name', e.target.value)}
            />
          </Field>
          <Field orientation="responsive">
            <FieldLabel htmlFor="sw-desc">描述</FieldLabel>
            <Textarea
              id="sw-desc"
              rows={2}
              value={form.description}
              onChange={(e) => onChange('description', e.target.value)}
            />
          </Field>
        </FieldGroup>
      </FieldSet>

      <Separator />

      <FieldSet>
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <FieldLegend variant="label" className="mb-0 text-xs font-medium text-muted-foreground">
            认证与会话策略
          </FieldLegend>
          <span className="text-xs text-muted-foreground">{defaultHint}</span>
        </div>

        <FieldGroup>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="sw-auth-mode">认证方式</FieldLabel>
              <Select
                value={form.authMode}
                onValueChange={(v) => onChange('authMode', v as AuthMode)}
              >
                <SelectTrigger id="sw-auth-mode" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  <SelectGroup>
                    <SelectItem value="key">卡密登录</SelectItem>
                    <SelectItem value="password">账号密码</SelectItem>
                    <SelectItem value="mixed">混合模式（卡密 + 账号密码）</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
              <FieldDescription>{AUTH_MODE_DESC[form.authMode]}</FieldDescription>
            </Field>

            {showPasswordOptions && (
              <Field>
                <FieldLabel htmlFor="sw-register-policy">账号注册策略</FieldLabel>
                <Select
                  value={form.registerPolicy}
                  onValueChange={(v) =>
                    onChange('registerPolicy', v as PolicyFormState['registerPolicy'])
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
                <FieldDescription>
                  {form.registerPolicy === 'open' && '允许用户先注册账号，后续随时认领归属卡密'}
                  {form.registerPolicy === 'require_key' &&
                    '注册时须提供未使用卡密并自动归属该账号'}
                  {form.registerPolicy === 'disabled' && '仅管理员可在「用户管理」页面创建账号'}
                </FieldDescription>
              </Field>
            )}
          </div>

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
      </FieldSet>

      <Separator />

      <FieldSet>
        <FieldLegend variant="label" className="text-xs font-medium text-muted-foreground">
          自助解绑
        </FieldLegend>
        <FieldGroup className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <Field>
            <FieldLabel htmlFor="sw-unbind-policy">解绑策略</FieldLabel>
            <Select
              value={form.unbindPolicy}
              onValueChange={(v) => onChange('unbindPolicy', v)}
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
      </FieldSet>
        </>
      )}

      {section === 'all' && <Separator />}

      {showSecurity && (
        <FieldSet>
        <FieldLegend variant="label" className="text-xs font-medium text-muted-foreground">
          安全防护与完整性校验（纯在线防破解）
        </FieldLegend>
        <FieldGroup>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="sw-fuzzy-threshold">模糊指纹匹配阈值（0.5–1.0）</FieldLabel>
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
              <FieldDescription>
                更换单部件后硬件因子加权相似度达到阈值时复用原设备绑定（按初始基线限制漂移，且必须命中唯一硬件锚点）
              </FieldDescription>
            </Field>
            <Field>
              <FieldLabel htmlFor="sw-attest-action">校验失败处置策略</FieldLabel>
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
              <FieldDescription>
                {form.attestationAction === 'disconnect'
                  ? '心跳完整性校验失败时立即踢下线并返回 403'
                  : '保持在线但标脏会话，密钥库与远端计算静默返回降级结果'}
              </FieldDescription>
            </Field>
          </div>

          <FieldGroup className="gap-2.5 rounded-lg border p-3">
            <FieldLabel htmlFor="sw-block-vm">
              <Field orientation="horizontal">
                <FieldContent>
                  <FieldTitle>拦截虚拟机 / 沙箱环境</FieldTitle>
                  <FieldDescription>
                    要求客户端上报环境安全信号，检测到虚拟化环境或缺失信号时拒绝登录
                  </FieldDescription>
                </FieldContent>
                <Switch
                  id="sw-block-vm"
                  checked={form.blockVm}
                  onCheckedChange={(v) => onChange('blockVm', Boolean(v))}
                />
              </Field>
            </FieldLabel>

            <Separator />

            <FieldLabel htmlFor="sw-block-debugger">
              <Field orientation="horizontal">
                <FieldContent>
                  <FieldTitle>拦截调试器 / Hook 注入</FieldTitle>
                  <FieldDescription>
                    要求客户端上报调试器信号；检测到异常或缺失信号时按「校验失败处置策略」拒绝或静默标脏
                  </FieldDescription>
                </FieldContent>
                <Switch
                  id="sw-block-debugger"
                  checked={form.blockDebugger}
                  onCheckedChange={(v) => onChange('blockDebugger', Boolean(v))}
                />
              </Field>
            </FieldLabel>

            <Separator />

            <FieldLabel htmlFor="sw-require-attest">
              <Field orientation="horizontal">
                <FieldContent>
                  <FieldTitle>强制心跳完整性校验</FieldTitle>
                  <FieldDescription>
                    每次心跳下发随机挑战，要求客户端回传 HMAC-SHA256 完整性证明
                  </FieldDescription>
                </FieldContent>
                <Switch
                  id="sw-require-attest"
                  checked={form.requireAttestation}
                  onCheckedChange={(v) => onChange('requireAttestation', Boolean(v))}
                />
              </Field>
            </FieldLabel>
          </FieldGroup>

          <Field>
            <FieldLabel htmlFor="sw-attest-secret">完整性校验密钥</FieldLabel>
            <Input
              id="sw-attest-secret"
              className="font-mono text-xs"
              value={form.attestSecret}
              onChange={(e) => onChange('attestSecret', e.target.value)}
              placeholder={form.requireAttestation ? '必填，最多 128 字节' : '开启完整性校验时必填'}
            />
          </Field>

          <Field>
            <FieldLabel htmlFor="sw-attest-digests">
              允许的客户端摘要白名单（每行或逗号分隔，最多 8 项）
            </FieldLabel>
            <Textarea
              id="sw-attest-digests"
              rows={2}
              className="font-mono text-xs"
              value={form.attestDigests}
              onChange={(e) => onChange('attestDigests', e.target.value)}
              placeholder="留空则仅校验 HMAC(secret, nonce)；填写后按 HMAC(secret, nonce:digest) 校验"
            />
          </Field>

          <Field>
            <FieldLabel htmlFor="sw-attest-probes">
              随机区间抽检表（每行 offset:length:digest，最多 32 项）
            </FieldLabel>
            <Textarea
              id="sw-attest-probes"
              rows={2}
              className="font-mono text-xs"
              value={form.attestProbes}
              onChange={(e) => onChange('attestProbes', e.target.value)}
              placeholder="例如 0:4096:sha256hex；配置后心跳随机下发 offset/length，校验 HMAC(secret, nonce:offset:length:digest)"
            />
          </Field>
        </FieldGroup>
        </FieldSet>
      )}
    </>
  )
}
