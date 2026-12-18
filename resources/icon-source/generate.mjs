import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { chromium } from '@playwright/test'
import { buildWindowsIcoFromPng } from '../../config/scripts/trim-windows-icon-source.mjs'

const file = (name) => resolve(import.meta.dirname, '..', name)
const save = (name, data) => writeFileSync(file(name), data)
const logo = readFileSync(file('logo.svg'), 'utf8')
const mark = logo.slice(logo.indexOf('>') + 1, logo.indexOf('</svg>'))
const classic = ['#203958', '#0a1020', '#62e3c0']
const ocean = ['#177ddd', '#083683', '#93f8ee']
const dusk = ['#a175ea', '#423995', '#ffda8a']

function tile([top, bottom, accent], inset) {
  const size = 1024 - 2 * inset
  const symbol = mark.replaceAll('fill="white" id=', `fill="${accent}" id=`)
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">
    <defs><linearGradient id="sky" x1="0" y1="0" x2=".5" y2="1">
      <stop stop-color="${top}"/><stop offset="1" stop-color="${bottom}"/>
    </linearGradient></defs>
    <svg x="${inset}" y="${inset}" width="${size}" height="${size}" viewBox="0 0 1024 1024">
      <rect width="1024" height="1024" rx="232" fill="url(#sky)"/>
      <rect x="6" y="6" width="1012" height="1012" rx="226" fill="none" stroke="#ffffff" stroke-opacity=".13" stroke-width="12"/>
      <g transform="translate(128 128) scale(8)">${symbol}</g>
    </svg>
  </svg>`
}

function chunk(kind, bytes) {
  const header = Buffer.alloc(8)
  header.write(kind, 0, 4, 'ascii')
  header.writeUInt32BE(8 + bytes.length, 4)
  return Buffer.concat([header, bytes])
}

const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.DEVCREW_ICON_CHROMIUM
})
try {
  const page = await browser.newPage()
  async function raster(svg, width, height = width) {
    return Buffer.from(
      await page.evaluate(
        async ({ svg, width, height }) => {
          const img = new Image()
          img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
          await img.decode()
          const canvas = document.createElement('canvas')
          canvas.width = width
          canvas.height = height
          canvas.getContext('2d').drawImage(img, 0, 0, width, height)
          return canvas.toDataURL().split(',')[1]
        },
        { svg, width, height }
      ),
      'base64'
    )
  }
  const png = await raster(tile(classic, 100), 1024)
  save('build/icon.png', png)
  save('build/icon.ico', buildWindowsIcoFromPng(png))
  // macOS list icons need more coverage at small sizes.
  const slots = {
    icp4: 16,
    ic11: 32,
    icp5: 32,
    ic12: 64,
    icp6: 64,
    ic07: 128,
    ic13: 256,
    ic08: 256,
    ic14: 512,
    ic09: 512,
    ic10: 1024
  }
  const chunks = []
  for (const [kind, size] of Object.entries(slots)) {
    chunks.push(chunk(kind, await raster(tile(classic, size <= 64 ? 16 : 100), size)))
  }
  save('build/icon.icns', chunk('icns', Buffer.concat(chunks)))
  save('icon.png', await raster(tile(classic, 16), 256))
  save('icon-dev.png', await raster(tile(['#394f76', '#111933', '#ffbf73'], 16), 256))
  save('app-icons/orca-watercolor.png', await raster(tile(dusk, 100), 1024))
  save('app-icons/orca-blue.png', await raster(tile(ocean, 100), 1024))
  for (const scale of [1, 2]) {
    const tray = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="7 6 84 84">${mark.replaceAll('white', 'black')}</svg>`
    save(
      `tray/orca-menu-barTemplate${scale === 2 ? '@2x' : ''}.png`,
      await raster(tray, 22 * scale, 14 * scale)
    )
  }
  save('icon-source/icon.icon/Assets/logo.svg', logo)
} finally {
  await browser.close()
}
