import { create } from 'zustand'

type ImageViewerState = {
  image: { url: string; name: string } | null
  open: (url: string, name: string) => void
  close: () => void
}

export const useImageViewer = create<ImageViewerState>((set) => ({
  image: null,
  open: (url, name) => set({ image: { url, name } }),
  close: () => set({ image: null }),
}))

export const openImageViewer = (url: string, name: string) => {
  useImageViewer.getState().open(url, name)
}

export const closeImageViewer = () => {
  useImageViewer.getState().close()
}
