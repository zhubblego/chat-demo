;(function () {
  'use strict'

  var bridge = window.ChatDemoAnnotation
  var params = new URLSearchParams(window.location.search)
  var mode = params.get('mode') === 'overlay' ? 'overlay' : 'edit'
  var COLORS = ['#3964FE', '#EC1313', '#16A34A', '#F59E0B', '#7C3AED']
  var state = {
    annotations: [],
    frameMeta: null,
    image: null,
    imageRect: null,
    stage: null,
    layer: null,
    tool: 'select',
    selectedId: null,
    undoStack: [],
    redoStack: [],
    drawing: null,
    shapeCounter: 1,
    submitting: false,
    pinned: false,
    controlsOpen: false,
  }

  function clamp(value) {
    var number = Number(value)
    if (!Number.isFinite(number)) {
      return 0
    }
    return Math.max(0, Math.min(1, number))
  }

  function parseJson(raw, fallback) {
    try {
      return JSON.parse(raw)
    } catch (error) {
      return fallback
    }
  }

  function readBridgeState() {
    if (!bridge || typeof bridge.getState !== 'function') {
      return null
    }
    return parseJson(bridge.getState(), null)
  }

  function colorWithAlpha(color, alpha) {
    var match = /^#([0-9a-fA-F]{6})$/.exec(color || '')
    if (!match) {
      return 'rgba(57,100,254,' + alpha + ')'
    }
    var hex = match[1]
    var r = parseInt(hex.slice(0, 2), 16)
    var g = parseInt(hex.slice(2, 4), 16)
    var b = parseInt(hex.slice(4, 6), 16)
    return 'rgba(' + r + ',' + g + ',' + b + ',' + alpha + ')'
  }

  function addLabel(layer, x, y, label, color, overlayMode) {
    if (!label) {
      return
    }
    var radius = overlayMode ? 10 : 9
    var group = new Konva.Group({
      x: Math.max(radius + 4, x - 4),
      y: Math.max(radius + 4, y - 4),
      listening: false,
    })
    group.add(
      new Konva.Circle({
        x: 0,
        y: 0,
        radius: radius,
        fill: color,
        stroke: '#ffffff',
        strokeWidth: 1,
      })
    )
    group.add(
      new Konva.Text({
        x: -radius,
        y: -7,
        width: radius * 2,
        height: 14,
        text: String(label),
        align: 'center',
        verticalAlign: 'middle',
        fontSize: 11,
        fontStyle: 'bold',
        fill: '#ffffff',
        listening: false,
      })
    )
    layer.add(group)
  }

  function drawAnnotations(layer, area, overlayMode) {
    var selectedId = overlayMode ? null : state.selectedId
    var interactive = !overlayMode && state.tool === 'select'
    state.annotations.forEach(function (item, index) {
      var color = item.color || COLORS[index % COLORS.length]
      var selected = selectedId && item.id === selectedId
      var strokeWidth = (overlayMode ? 4 : 3) + (selected ? 1.5 : 0)
      var common = {
        stroke: color,
        strokeWidth: strokeWidth,
        name: 'annotation',
        id: 'ann-' + item.id,
        listening: interactive,
      }
      if (selected) {
        common.shadowColor = '#ffffff'
        common.shadowBlur = 6
        common.shadowOpacity = 0.9
      }
      if (item.type === 'circle' && item.x !== undefined && item.y !== undefined) {
        var cx = area.x + clamp(item.x) * area.w
        var cy = area.y + clamp(item.y) * area.h
        var cw = clamp(item.w) * area.w
        var ch = clamp(item.h) * area.h
        layer.add(
          new Konva.Ellipse(
            Object.assign({}, common, {
              x: cx + cw / 2,
              y: cy + ch / 2,
              radiusX: cw / 2,
              radiusY: ch / 2,
              fill: colorWithAlpha(color, overlayMode ? 0.12 : 0.08),
            })
          )
        )
        addLabel(layer, cx, cy, item.label, color, overlayMode)
      } else if (item.type === 'rect' && item.x !== undefined && item.y !== undefined) {
        var rx = area.x + clamp(item.x) * area.w
        var ry = area.y + clamp(item.y) * area.h
        var rw = clamp(item.w) * area.w
        var rh = clamp(item.h) * area.h
        layer.add(
          new Konva.Rect(
            Object.assign({}, common, {
              x: rx,
              y: ry,
              width: rw,
              height: rh,
              cornerRadius: 4,
              fill: colorWithAlpha(color, overlayMode ? 0.1 : 0.06),
            })
          )
        )
        addLabel(layer, rx, ry, item.label, color, overlayMode)
      } else if (item.type === 'arrow' && item.x1 !== undefined) {
        var x1 = area.x + clamp(item.x1) * area.w
        var y1 = area.y + clamp(item.y1) * area.h
        var x2 = area.x + clamp(item.x2) * area.w
        var y2 = area.y + clamp(item.y2) * area.h
        layer.add(
          new Konva.Arrow(
            Object.assign({}, common, {
              points: [x1, y1, x2, y2],
              pointerLength: overlayMode ? 11 : 10,
              pointerWidth: overlayMode ? 11 : 10,
              lineCap: 'round',
              lineJoin: 'round',
            })
          )
        )
        addLabel(layer, x1, y1, item.label, color, overlayMode)
      } else if (item.type === 'pen' && Array.isArray(item.points) && item.points.length > 1) {
        var flat = []
        item.points.forEach(function (point) {
          flat.push(area.x + clamp(point.x) * area.w)
          flat.push(area.y + clamp(point.y) * area.h)
        })
        layer.add(
          new Konva.Line(
            Object.assign({}, common, {
              points: flat,
              lineCap: 'round',
              lineJoin: 'round',
              tension: 0,
            })
          )
        )
      } else if (item.type === 'text' && item.text) {
        var tx = area.x + clamp(item.x) * area.w
        var ty = area.y + clamp(item.y) * area.h
        layer.add(
          new Konva.Text(
            Object.assign({}, common, {
              x: tx,
              y: ty,
              text: item.text,
              fontSize: overlayMode ? 16 : 15,
              fontStyle: 'bold',
              fill: color,
              stroke: overlayMode ? '#ffffff' : undefined,
              strokeWidth: overlayMode ? 2 : 0,
              fillAfterStrokeEnabled: true,
              listening: interactive,
            })
          )
        )
      }
    })
  }

  function nextId(prefix) {
    state.shapeCounter += 1
    return prefix + '-' + Date.now().toString(36) + '-' + state.shapeCounter
  }

  function nextLabel() {
    var count = 0
    state.annotations.forEach(function (item) {
      if (item.type === 'circle' || item.type === 'rect' || item.type === 'arrow') {
        count += 1
      }
    })
    return String(count + 1)
  }

  // ---------- overlay mode ----------
  function setupOverlay() {
    var container = document.getElementById('overlay')
    container.classList.remove('hidden')
    state.stage = new Konva.Stage({
      container: 'overlay',
      width: window.innerWidth,
      height: window.innerHeight,
      listening: false,
    })
    state.layer = new Konva.Layer({ listening: false })
    state.stage.add(state.layer)
    window.annotationOverlay = {
      refresh: function () {
        refreshOverlay()
      },
    }
    refreshOverlay()
    window.addEventListener('resize', function () {
      if (!state.stage) {
        return
      }
      state.stage.size({ width: window.innerWidth, height: window.innerHeight })
      refreshOverlay()
    })
    window.addEventListener('load', refreshOverlay)
  }

  function refreshOverlay() {
    var data = readBridgeState()
    if (!data) {
      return
    }
    state.frameMeta = data.frameMeta || null
    state.annotations = Array.isArray(data.annotations) ? data.annotations : []
    renderOverlay()
  }

  function fitRect(width, height, frameMeta, image) {
    var frameW =
      (frameMeta && frameMeta.imageWidth) ||
      (image && image.naturalWidth) ||
      width
    var frameH =
      (frameMeta && frameMeta.imageHeight) ||
      (image && image.naturalHeight) ||
      height
    if (!frameW || !frameH) {
      return { x: 0, y: 0, w: width, h: height }
    }
    var scale = Math.min(width / frameW, height / frameH)
    if (!isFinite(scale) || scale <= 0) {
      scale = 1
    }
    var drawW = frameW * scale
    var drawH = frameH * scale
    return {
      x: (width - drawW) / 2,
      y: (height - drawH) / 2,
      w: drawW,
      h: drawH,
    }
  }

  function renderOverlay() {
    if (!state.stage || !state.layer) {
      return
    }
    state.layer.destroyChildren()
    var area = fitRect(state.stage.width(), state.stage.height(), state.frameMeta, null)
    drawAnnotations(state.layer, area, true)
    state.layer.batchDraw()
  }

  // ---------- editor mode ----------
  function setupEditor() {
    document.getElementById('editor').classList.remove('hidden')
    state.stage = new Konva.Stage({
      container: 'stage',
      width: 1,
      height: 1,
    })
    state.layer = new Konva.Layer()
    state.stage.add(state.layer)
    bindEditorEvents()
    state.stage.on('mousedown touchstart', onPointerDown)
    state.stage.on('mousemove touchmove', onPointerMove)
    state.stage.on('mouseup touchend', onPointerUp)
    window.addEventListener('resize', function () {
      layoutEditor()
      renderEditor()
    })
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', function () {
        layoutEditor()
        renderEditor()
      })
    }
    window.annotationEditor = {
      reload: function () {
        reloadEditor()
      },
    }
    reloadEditor()
  }

  function reloadEditor() {
    var data = readBridgeState()
    if (!data) {
      return
    }
    state.annotations = Array.isArray(data.annotations) ? data.annotations : []
    state.selectedId = null
    state.undoStack = []
    state.redoStack = []
    state.submitting = false
    state.pinned = false
    state.controlsOpen = false
    var sendButton = document.getElementById('editor-send')
    if (sendButton) {
      sendButton.disabled = false
    }
    var questionInput = document.getElementById('question-input')
    if (questionInput) {
      questionInput.value = data.question || ''
    }
    setTool('pen')
    syncControls()
    state.frameMeta = data.frameMeta || null
    if (!data.imageDataUrl) {
      renderEditor()
      return
    }
    var image = new Image()
    image.onload = function () {
      state.image = image
      layoutEditor()
      renderEditor()
    }
    image.onerror = function () {
      state.image = null
      renderEditor()
    }
    image.src = data.imageDataUrl
    state.image = image.complete ? image : null
  }

  function layoutEditor() {
    if (!state.stage) {
      return
    }
    var wrap = document.getElementById('stage-wrap')
    if (!wrap) {
      return
    }
    var width = Math.max(1, wrap.clientWidth)
    var height = Math.max(1, wrap.clientHeight)
    state.stage.size({ width: width, height: height })
    state.imageRect = fitRect(width, height, state.frameMeta, state.image)
  }

  function renderEditor() {
    if (!state.layer || !state.stage) {
      return
    }
    state.layer.destroyChildren()
    var width = state.stage.width()
    var height = state.stage.height()
    state.layer.add(
      new Konva.Rect({
        x: 0,
        y: 0,
        width: width,
        height: height,
        fill: '#111111',
        listening: false,
      })
    )
    var rect = state.imageRect
    if (state.image && rect) {
      state.layer.add(
        new Konva.Image({
          image: state.image,
          x: rect.x,
          y: rect.y,
          width: rect.w,
          height: rect.h,
          listening: false,
        })
      )
    }
    var area = rect || { x: 0, y: 0, w: width, h: height }
    drawAnnotations(state.layer, area, false)
    if (state.drawing && state.drawing.preview) {
      state.layer.add(state.drawing.preview)
    }
    state.layer.batchDraw()
  }

  function pointerToNormalized() {
    var pos = state.stage.getPointerPosition()
    var rect = state.imageRect
    if (!pos || !rect) {
      return null
    }
    var x = (pos.x - rect.x) / rect.w
    var y = (pos.y - rect.y) / rect.h
    if (x < -0.02 || y < -0.02 || x > 1.02 || y > 1.02) {
      return null
    }
    return { x: clamp(x), y: clamp(y), px: pos.x, py: pos.y }
  }

  function pushHistory() {
    state.undoStack.push(JSON.stringify(state.annotations))
    if (state.undoStack.length > 50) {
      state.undoStack.shift()
    }
    state.redoStack = []
  }

  function currentToolColor() {
    return COLORS[state.annotations.length % COLORS.length]
  }

  function onPointerDown() {
    if (!state.stage || state.submitting) {
      return
    }
    if (!state.pinned && state.controlsOpen) {
      setControlsOpen(false)
    }
    var point = pointerToNormalized()
    if (!point) {
      return
    }
    if (state.tool === 'select') {
      var shape = state.stage.getIntersection(state.stage.getPointerPosition())
      if (shape) {
        var id = shape.id()
        if (id && id.indexOf('ann-') === 0) {
          state.selectedId = id.slice(4)
          renderEditor()
        }
      }
      return
    }
    if (state.tool === 'text') {
      var textInput = document.getElementById('text-input')
      var text = textInput ? textInput.value.trim() : ''
      if (!text) {
        return
      }
      pushHistory()
      state.annotations.push({
        id: nextId('human'),
        type: 'text',
        author: 'human',
        x: point.x,
        y: point.y,
        text: text,
        color: currentToolColor(),
      })
      renderEditor()
      return
    }
    var color = currentToolColor()
    var start = { x: point.x, y: point.y }
    if (state.tool === 'pen') {
      state.drawing = {
        tool: 'pen',
        points: [start],
        color: color,
        preview: new Konva.Line({
          points: [point.px, point.py],
          stroke: color,
          strokeWidth: 3,
          lineCap: 'round',
          lineJoin: 'round',
          listening: false,
        }),
      }
      renderEditor()
      return
    }
    if (state.tool === 'circle' || state.tool === 'rect') {
      state.drawing = {
        tool: state.tool,
        start: start,
        color: color,
        preview: new Konva.Rect({
          x: point.px,
          y: point.py,
          width: 0,
          height: 0,
          stroke: color,
          strokeWidth: 3,
          dash: [6, 4],
          listening: false,
        }),
      }
      renderEditor()
      return
    }
    if (state.tool === 'arrow') {
      state.drawing = {
        tool: 'arrow',
        start: start,
        color: color,
        preview: new Konva.Arrow({
          points: [point.px, point.py, point.px, point.py],
          stroke: color,
          strokeWidth: 3,
          pointerLength: 10,
          pointerWidth: 10,
          listening: false,
        }),
      }
      renderEditor()
    }
  }

  function onPointerMove() {
    if (!state.drawing || !state.stage) {
      return
    }
    var pos = state.stage.getPointerPosition()
    var rect = state.imageRect
    if (!pos || !rect) {
      return
    }
    var nx = clamp((pos.x - rect.x) / rect.w)
    var ny = clamp((pos.y - rect.y) / rect.h)
    var drawing = state.drawing
    if (drawing.tool === 'pen') {
      var last = drawing.points[drawing.points.length - 1]
      if (Math.abs(last.x - nx) < 0.003 && Math.abs(last.y - ny) < 0.003) {
        return
      }
      drawing.points.push({ x: nx, y: ny })
      var flat = []
      drawing.points.forEach(function (p) {
        flat.push(rect.x + p.x * rect.w)
        flat.push(rect.y + p.y * rect.h)
      })
      drawing.preview.points(flat)
      renderEditor()
      return
    }
    if (drawing.tool === 'circle' || drawing.tool === 'rect') {
      var x = Math.min(drawing.start.x, nx)
      var y = Math.min(drawing.start.y, ny)
      var w = Math.abs(nx - drawing.start.x)
      var h = Math.abs(ny - drawing.start.y)
      drawing.preview.setAttrs({
        x: rect.x + x * rect.w,
        y: rect.y + y * rect.h,
        width: w * rect.w,
        height: h * rect.h,
        cornerRadius: drawing.tool === 'circle' ? 999 : 4,
      })
      renderEditor()
      return
    }
    if (drawing.tool === 'arrow') {
      drawing.preview.points([
        rect.x + drawing.start.x * rect.w,
        rect.y + drawing.start.y * rect.h,
        rect.x + nx * rect.w,
        rect.y + ny * rect.h,
      ])
      renderEditor()
    }
  }

  function onPointerUp() {
    if (!state.drawing) {
      return
    }
    var drawing = state.drawing
    state.drawing = null
    if (drawing.tool === 'pen') {
      if (drawing.points.length < 2) {
        renderEditor()
        return
      }
      pushHistory()
      state.annotations.push({
        id: nextId('human'),
        type: 'pen',
        author: 'human',
        points: drawing.points,
        color: drawing.color,
      })
      renderEditor()
      return
    }
    var pos = state.stage.getPointerPosition()
    var rect = state.imageRect
    if (!pos || !rect) {
      renderEditor()
      return
    }
    var endX = clamp((pos.x - rect.x) / rect.w)
    var endY = clamp((pos.y - rect.y) / rect.h)
    if (drawing.tool === 'arrow') {
      var dx = endX - drawing.start.x
      var dy = endY - drawing.start.y
      if (Math.sqrt(dx * dx + dy * dy) < 0.01) {
        renderEditor()
        return
      }
      pushHistory()
      state.annotations.push({
        id: nextId('human'),
        type: 'arrow',
        author: 'human',
        x1: drawing.start.x,
        y1: drawing.start.y,
        x2: endX,
        y2: endY,
        label: nextLabel(),
        color: drawing.color,
      })
      renderEditor()
      return
    }
    var x = Math.min(drawing.start.x, endX)
    var y = Math.min(drawing.start.y, endY)
    var w = Math.abs(endX - drawing.start.x)
    var h = Math.abs(endY - drawing.start.y)
    if (w < 0.01 || h < 0.01) {
      renderEditor()
      return
    }
    pushHistory()
    state.annotations.push({
      id: nextId('human'),
      type: drawing.tool,
      author: 'human',
      x: x,
      y: y,
      w: w,
      h: h,
      label: nextLabel(),
      color: drawing.color,
    })
    renderEditor()
  }

  function setTool(tool) {
    state.tool = tool
    state.selectedId = null
    document.querySelectorAll('#tool-row [data-tool]').forEach(function (button) {
      button.classList.toggle('active', button.getAttribute('data-tool') === tool)
    })
    var textRow = document.getElementById('text-row')
    if (textRow) {
      textRow.classList.toggle('hidden', tool !== 'text')
    }
    renderEditor()
  }

  function setControlsOpen(open) {
    state.controlsOpen = Boolean(open)
    syncControls()
  }

  function setPinned(pinned) {
    state.pinned = Boolean(pinned)
    state.controlsOpen = state.pinned
    syncControls()
  }

  function syncControls() {
    var showControls = state.pinned || state.controlsOpen
    var toolRow = document.getElementById('tool-row')
    if (toolRow) {
      toolRow.classList.toggle('hidden', !showControls)
    }
    var dock = document.querySelector('.editor-dock')
    if (dock) {
      dock.classList.toggle('hidden', !showControls)
    }
    var ball = document.getElementById('tool-ball')
    if (ball) {
      ball.classList.toggle('hidden', state.pinned)
    }
    var pin = document.getElementById('tool-pin')
    if (pin) {
      pin.classList.toggle('active', state.pinned)
      pin.setAttribute('aria-pressed', state.pinned ? 'true' : 'false')
      pin.textContent = state.pinned ? '已钉住' : '钉住'
    }
  }

  function bindToolBall() {
    var ball = document.getElementById('tool-ball')
    if (!ball) {
      return
    }
    var drag = null
    ball.addEventListener('pointerdown', function (event) {
      event.preventDefault()
      try {
        ball.setPointerCapture(event.pointerId)
      } catch (_error) {
        // 某些 WebView 不支持指针捕获，拖动仍可继续
      }
      var rect = ball.getBoundingClientRect()
      drag = {
        id: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        offsetX: event.clientX - rect.left,
        offsetY: event.clientY - rect.top,
        moved: false,
      }
      ball.classList.add('dragging')
    })
    ball.addEventListener('pointermove', function (event) {
      if (!drag || event.pointerId !== drag.id) {
        return
      }
      var dx = event.clientX - drag.startX
      var dy = event.clientY - drag.startY
      if (!drag.moved && Math.sqrt(dx * dx + dy * dy) < 8) {
        return
      }
      drag.moved = true
      var size = ball.offsetWidth || 48
      var left = Math.max(4, Math.min(window.innerWidth - size - 4, event.clientX - drag.offsetX))
      var top = Math.max(4, Math.min(window.innerHeight - size - 4, event.clientY - drag.offsetY))
      ball.style.left = left + 'px'
      ball.style.top = top + 'px'
      ball.style.right = 'auto'
      ball.style.marginTop = '0'
      ball.style.transform = 'none'
    })
    var endDrag = function (event) {
      if (!drag || event.pointerId !== drag.id) {
        return
      }
      var moved = drag.moved
      drag = null
      ball.classList.remove('dragging')
      if (!moved) {
        setControlsOpen(!state.controlsOpen)
      }
    }
    ball.addEventListener('pointerup', endDrag)
    ball.addEventListener('pointercancel', function (event) {
      if (!drag || event.pointerId !== drag.id) {
        return
      }
      drag = null
      ball.classList.remove('dragging')
    })
  }

  function bindEditorEvents() {
    document.querySelectorAll('#tool-row [data-tool]').forEach(function (button) {
      button.addEventListener('click', function () {
        setTool(button.getAttribute('data-tool'))
      })
    })
    var pinButton = document.getElementById('tool-pin')
    if (pinButton) {
      pinButton.addEventListener('click', function () {
        setPinned(!state.pinned)
      })
    }
    bindToolBall()
    document.getElementById('tool-undo').addEventListener('click', function () {
      if (state.undoStack.length === 0) {
        return
      }
      state.redoStack.push(JSON.stringify(state.annotations))
      state.annotations = parseJson(state.undoStack.pop(), [])
      state.selectedId = null
      renderEditor()
    })
    document.getElementById('tool-redo').addEventListener('click', function () {
      if (state.redoStack.length === 0) {
        return
      }
      state.undoStack.push(JSON.stringify(state.annotations))
      state.annotations = parseJson(state.redoStack.pop(), [])
      state.selectedId = null
      renderEditor()
    })
    document.getElementById('tool-delete').addEventListener('click', function () {
      if (!state.selectedId) {
        return
      }
      pushHistory()
      state.annotations = state.annotations.filter(function (item) {
        return item.id !== state.selectedId
      })
      state.selectedId = null
      renderEditor()
    })
    document.getElementById('tool-clear').addEventListener('click', function () {
      if (state.annotations.length === 0) {
        return
      }
      pushHistory()
      state.annotations = []
      state.selectedId = null
      renderEditor()
    })
    document.getElementById('editor-cancel').addEventListener('click', function () {
      if (bridge && typeof bridge.cancel === 'function') {
        bridge.cancel()
      }
    })
    document.getElementById('editor-send').addEventListener('click', function () {
      if (state.submitting) {
        return
      }
      state.submitting = true
      var button = document.getElementById('editor-send')
      if (button) {
        button.disabled = true
      }
      var questionInput = document.getElementById('question-input')
      var question = questionInput ? questionInput.value.trim() : ''
      var items = state.annotations.map(function (item) {
        var copy = Object.assign({}, item)
        copy.author = 'human'
        return copy
      })
      var annotatedImage = ''
      try {
        annotatedImage = state.stage.toDataURL({ pixelRatio: 1, mimeType: 'image/png' })
      } catch (error) {
        annotatedImage = ''
      }
      if (bridge && typeof bridge.submit === 'function') {
        bridge.submit(
          JSON.stringify({
            annotations: items,
            annotatedImage: annotatedImage,
            question: question,
          })
        )
      }
    })
  }

  function boot() {
    if (typeof Konva === 'undefined') {
      return
    }
    if (mode === 'overlay') {
      setupOverlay()
    } else {
      setupEditor()
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot)
  } else {
    boot()
  }
})()
