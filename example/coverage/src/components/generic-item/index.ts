Component({
  properties: {
    label: { type: String, value: '默认抽象组件' },
    meta: { type: String, value: 'generic-item/index.ts' },
    selected: { type: Boolean, value: false },
  },

  methods: {
    select() {
      this.triggerEvent('select', {
        label: this.data.label,
        selected: !this.data.selected,
      })
    },
  },
})
