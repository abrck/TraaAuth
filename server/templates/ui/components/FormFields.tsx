import React from 'react'
import { AlertCircle } from 'lucide-react'
import {
  Alert,
  AlertDescription,
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuSeparator,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  Field,
  FieldLabel,
  Input,
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
  Spinner
} from '@traa/ui'

export function ErrorAlert({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <Alert variant="destructive">
      <AlertCircle />
      <AlertDescription className="flex items-center justify-between gap-3">
        <span>{message}</span>
        {onRetry && (
          <Button variant="outline" size="xs" onClick={onRetry}>
            重试
          </Button>
        )}
      </AlertDescription>
    </Alert>
  )
}

export function TableSkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <div className="flex flex-col gap-2 rounded-lg border p-3">
      {Array.from({ length: rows }).map((_, i) => (
        <Skeleton key={i} className="h-9 w-full" />
      ))}
    </div>
  )
}

export function LoadMoreButton({
  cursor,
  loading,
  onLoadMore
}: {
  cursor: string | null
  loading: boolean
  onLoadMore: () => void
}) {
  if (!cursor) return null
  return (
    <div className="flex justify-center">
      <Button variant="outline" size="sm" disabled={loading} onClick={onLoadMore}>
        {loading && <Spinner data-icon="inline-start" />}
        加载更多
      </Button>
    </div>
  )
}

export function SeatModeFields({
  idPrefix,
  seatMode,
  maxDevices,
  allowKeep = false,
  maxDevicesPlaceholder = '1',
  onSeatModeChange,
  onMaxDevicesChange
}: {
  idPrefix: string
  seatMode: string
  maxDevices: string
  allowKeep?: boolean
  maxDevicesPlaceholder?: string
  onSeatModeChange: (nextMode: string, nextMaxDevices: string) => void
  onMaxDevicesChange: (value: string) => void
}) {
  const showMaxDevices = seatMode !== 'unlimited'
  return (
    <>
      <Field>
        <FieldLabel htmlFor={`${idPrefix}-seat-mode`}>席位模式</FieldLabel>
        <Select
          value={seatMode}
          onValueChange={(v) => {
            const nextMax =
              v === 'unlimited'
                ? '0'
                : maxDevices === '0' || !maxDevices
                  ? '1'
                  : maxDevices
            onSeatModeChange(v, nextMax)
          }}
        >
          <SelectTrigger id={`${idPrefix}-seat-mode`} className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper">
            <SelectGroup>
              {allowKeep && <SelectItem value="__keep__">保持原模式</SelectItem>}
              <SelectItem value="node_locked">设备锁定</SelectItem>
              <SelectItem value="floating">浮动席位</SelectItem>
              <SelectItem value="unlimited">不限席位</SelectItem>
            </SelectGroup>
          </SelectContent>
        </Select>
      </Field>

      {showMaxDevices && (
        <Field>
          <FieldLabel htmlFor={`${idPrefix}-devices`}>
            {seatMode === 'floating' ? '并发席位上限' : '绑定设备上限'}
          </FieldLabel>
          <Input
            id={`${idPrefix}-devices`}
            type="number"
            min={1}
            max={200}
            className="font-mono tabular-nums"
            value={maxDevices}
            onChange={(e) => onMaxDevicesChange(e.target.value)}
            placeholder={maxDevicesPlaceholder}
          />
        </Field>
      )}
    </>
  )
}

export interface ActionMenuItemSpec {
  label: string
  onSelect: () => void
  disabled?: boolean
  destructive?: boolean
  hidden?: boolean
}

export function ActionMenuGroups({
  groups,
  kind
}: {
  groups: ActionMenuItemSpec[][]
  kind: 'dropdown' | 'context'
}) {
  const Group = kind === 'dropdown' ? DropdownMenuGroup : ContextMenuGroup
  const Item = kind === 'dropdown' ? DropdownMenuItem : ContextMenuItem
  const Sep = kind === 'dropdown' ? DropdownMenuSeparator : ContextMenuSeparator
  const visibleGroups = groups
    .map((group) => group.filter((item) => !item.hidden))
    .filter((group) => group.length > 0)

  return (
    <>
      {visibleGroups.map((group, gi) => (
        <React.Fragment key={gi}>
          {gi > 0 && <Sep />}
          <Group>
            {group.map((item) => (
              <Item
                key={item.label}
                disabled={item.disabled}
                variant={item.destructive ? 'destructive' : undefined}
                onSelect={item.onSelect}
              >
                {item.label}
              </Item>
            ))}
          </Group>
        </React.Fragment>
      ))}
    </>
  )
}

export function ConfirmActionDialog({
  open,
  title,
  description,
  confirmLabel = '确认',
  danger = false,
  busy = false,
  onClose,
  onConfirm
}: {
  open: boolean
  title: string
  description: string
  confirmLabel?: string
  danger?: boolean
  busy?: boolean
  onClose: () => void
  onConfirm: () => void
}) {
  return (
    <AlertDialog open={open} onOpenChange={(o) => !o && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>取消</AlertDialogCancel>
          <AlertDialogAction
            variant={danger ? 'destructive' : 'default'}
            disabled={busy}
            onClick={onConfirm}
          >
            {busy && <Spinner data-icon="inline-start" />}
            {confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
