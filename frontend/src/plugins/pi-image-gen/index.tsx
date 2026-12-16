import { Image as ImageIcon } from 'lucide-react'
import type { RendererPlugin } from '@/types/plugin'
import { useAppStore } from '@/stores/app-store'
import { ImageGenSettingsTab } from './ImageGenSettingsTab'
import { ImageGenToolCard } from './ImageGenToolCard'

export const piImageGenPlugin: RendererPlugin = {
  manifest: {
    id: 'pi-image-gen',
    name: '图像生成 (pi-image-gen)',
    version: '0.1.0',
    description:
      '配置图像生成模型（API URL / Key / 模型选择），启用后在设置中显示配置页并向 Pi 暴露 generate_image 图像生成工具。',
    author: 'Pi-App',
    defaultEnabled: true
  },
  toolRenderers: {
    generate_image: ImageGenToolCard
  },
  slashCommands: [
    {
      name: 'image-gen',
      description: '打开图像生成模型配置设置',
      usage: '/image-gen',
      source: 'plugin',
      pluginName: '图像生成',
      run: () => {
        useAppStore.getState().setSettingsOpen(true, 'plugin:pi-image-gen')
      }
    }
  ],
  settingsTab: ImageGenSettingsTab,
  settingsTabLabel: '图像生成',
  settingsTabIcon: ImageIcon
}
