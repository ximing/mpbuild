type BadgeTone = 'info' | 'success' | 'warning'

const nextTone: Record<BadgeTone, BadgeTone> = {
  info: 'success',
  success: 'warning',
  warning: 'info',
}

Component({
  properties: {
    label: { type: String, value: '构建状态' },
    value: { type: String, value: '通过' },
    tone: { type: String, value: 'success' },
  },

  methods: {
    cycleTone() {
      const current = this.data.tone as BadgeTone
      const tone = nextTone[current] ?? 'info'
      this.triggerEvent('change', { tone })
    },
  },
})
