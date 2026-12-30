import {
  Activity,
  AppWindow,
  Cpu,
  Database,
  FileCode2,
  FileText,
  FolderCode,
  KeyRound,
  LayoutDashboard,
  Server,
  Settings,
  Shield,
  Sliders,
  Sparkles,
  TriangleAlert,
  User,
  Users
} from 'lucide-react'

export function renderPageIcon(iconName?: string) {
  switch ((iconName || '').toLowerCase()) {
    case 'layout-dashboard':
      return <LayoutDashboard />
    case 'key-round':
      return <KeyRound />
    case 'users':
      return <Users />
    case 'user':
      return <User />
    case 'cpu':
      return <Cpu />
    case 'file-text':
      return <FileText />
    case 'settings':
      return <Settings />
    case 'sparkles':
      return <Sparkles />
    case 'activity':
      return <Activity />
    case 'database':
      return <Database />
    case 'folder-code':
      return <FolderCode />
    case 'triangle-alert':
      return <TriangleAlert />
    case 'shield':
      return <Shield />
    case 'sliders':
      return <Sliders />
    case 'app-window':
      return <AppWindow />
    case 'server':
      return <Server />
    default:
      return <FileCode2 />
  }
}
