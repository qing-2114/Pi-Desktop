import { ShieldCheck } from 'lucide-react'
import type { RendererPlugin } from '@/types/plugin'
import { useAppStore } from '@/stores/app-store'
import { WithoutTunSettingsTab } from './WithoutTunSettingsTab'

export const piWithoutTunPlugin: RendererPlugin = {
  manifest: {
    id: 'pi-without-tun',
    name: '免 TUN 系统代理 (pi-without-tun)',
    version: '0.1.0',
    description:
      '开启后无需启用代理软件的 TUN 虚拟网卡模式，自动接管系统代理（HTTP/HTTPS/SOCKS5/PAC）或手动代理，使境外大模型 API 与联网请求正常访问。',
    author: 'Pi-App',
    defaultEnabled: true
  },
  slashCommands: [
    {
      name: 'proxy',
      description: '打开免 TUN 系统代理配置与连通性测试',
      usage: '/proxy',
      source: 'plugin',
      pluginName: '免 TUN 代理',
      run: () => {
        useAppStore.getState().setSettingsOpen(true, 'plugin:pi-without-tun')
      }
    }
  ],
  settingsTab: WithoutTunSettingsTab,
  settingsTabLabel: '免 TUN 代理',
  settingsTabIcon: ShieldCheck
}
