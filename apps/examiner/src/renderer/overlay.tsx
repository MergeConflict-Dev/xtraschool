import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'

import '@extraschool/ui/styles.css'
import './overlay.css'

import { Card } from './overlay/Card'

/**
 * The examiner card window's entry point.
 *
 * Thin on purpose: the card itself lives in overlay/Card.tsx so it can be
 * rendered by a test without this file trying to mount it into a document
 * that has no #overlay-root.
 */

const root = document.getElementById('overlay-root')
if (!root) throw new Error('#overlay-root is missing from overlay.html')

createRoot(root).render(
  <StrictMode>
    <Card />
  </StrictMode>,
)
