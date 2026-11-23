/**
 * The progress line above the word list.
 *
 * What is worth testing here is not that a number renders. It is the two
 * judgements the component makes: that it says nothing when there is
 * nothing to say, and that it stops polling when the work is finished --
 * a portal is left open on this screen all day, and a poll that never
 * stops is a request every five seconds for the rest of the afternoon.
 */

import type { AudioProgressOut } from '@extraschool/api-client'
import { screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { api } from '../api/client'
import { renderApp } from '../test-utils'
import { AudioProgress } from './AudioProgress'

function progressReturns(progress: Partial<AudioProgressOut> = {}) {
  const spoken = progress.spoken ?? 0
  const speakable = progress.speakable ?? 0
  return vi.spyOn(api.spellbee, 'audioProgress').mockResolvedValue({
    data: {
      spoken,
      speakable,
      pending: speakable - spoken,
      never_played: 0,
      done: spoken >= speakable,
      ...progress,
    },
    meta: { request_id: null },
  })
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('while words are still being spoken', () => {
  it('says how far along it is', async () => {
    progressReturns({ spoken: 50, speakable: 450 })
    renderApp(<AudioProgress />)

    expect(await screen.findByText(/generating indian audio/i)).toBeInTheDocument()
    expect(screen.getByText('50 of 450 words')).toBeInTheDocument()
  })

  it('says how many are left, and that a contest still works without them', async () => {
    progressReturns({ spoken: 50, speakable: 450 })
    renderApp(<AudioProgress />)

    const note = await screen.findByText(/400 still to go/i)
    // The honest half. The examiner falls back per word, so an unfinished
    // run delays nobody -- and a banner that implied otherwise would have
    // people waiting on something they did not need to wait for.
    expect(note).toHaveTextContent(/british voice/i)
  })

  it('reports the fraction to a screen reader, not just the bar', async () => {
    progressReturns({ spoken: 50, speakable: 450 })
    renderApp(<AudioProgress />)

    const bar = await screen.findByRole('progressbar')
    expect(bar).toHaveAttribute('aria-valuenow', '50')
    expect(bar).toHaveAttribute('aria-valuemax', '450')
    expect(bar).toHaveAttribute('aria-valuetext', '50 of 450 words')
  })
})

describe('when every word has been spoken', () => {
  it('stays on screen and says so', async () => {
    progressReturns({ spoken: 450, speakable: 450 })
    renderApp(<AudioProgress />)

    // Stays rather than disappearing: "ready" is the thing somebody
    // checks before a contest, and an absent banner reads the same as one
    // that has not loaded yet.
    expect(await screen.findByText(/indian audio ready/i)).toBeInTheDocument()
    expect(screen.getByText('450 of 450 words')).toBeInTheDocument()
  })
})

describe('when there is nothing to report', () => {
  it('says nothing while it is still loading', () => {
    progressReturns({ spoken: 0, speakable: 10 })
    const { container } = renderApp(<AudioProgress />)
    expect(container.querySelector('.es-audioProgress')).toBeNull()
  })

  it('says nothing if the list holds only words that are never played', async () => {
    // A portal holding nothing but the national first round is complete
    // with zero recordings. "0 of 0" would be a bar that never fills.
    const asked = progressReturns({ spoken: 0, speakable: 0 })
    const { container } = renderApp(<AudioProgress />)

    await waitFor(() => expect(asked).toHaveBeenCalled())
    expect(container.querySelector('.es-audioProgress')).toBeNull()
  })

  it('says nothing when the count cannot be fetched', async () => {
    const asked = vi.spyOn(api.spellbee, 'audioProgress').mockRejectedValue(new Error('offline'))
    const { container } = renderApp(<AudioProgress />)

    await waitFor(() => expect(asked).toHaveBeenCalled())
    // A reassurance that cannot be given is better left unsaid than shown
    // as an error banner over somebody's word list.
    expect(container.querySelector('.es-audioProgress')).toBeNull()
  })
})

describe('the words that are never played', () => {
  it('accounts for the gap between its own count and the word list', async () => {
    // The real shape of the test list: 600 words, 120 of them the
    // national first round. Without this sentence the banner reads
    // "480 of 480" under a card reading 600, and the 120 look lost.
    progressReturns({ spoken: 480, speakable: 480, never_played: 120 })
    renderApp(<AudioProgress />)

    const aside = await screen.findByText(/the other 120 words/i)
    expect(aside).toHaveTextContent(/national level 1/i)
    expect(aside).toHaveTextContent(/never played aloud/i)
  })

  it('says it while words are still being generated too', async () => {
    // The question is asked most while the bar is moving, which is when
    // somebody is watching it and counting.
    progressReturns({ spoken: 50, speakable: 480, never_played: 120 })
    renderApp(<AudioProgress />)

    expect(await screen.findByText(/the other 120 words/i)).toBeInTheDocument()
  })

  it('reads as one word when there is one', async () => {
    progressReturns({ spoken: 1, speakable: 1, never_played: 1 })
    renderApp(<AudioProgress />)

    const aside = await screen.findByText(/the other 1 word is/i)
    expect(aside).toHaveTextContent(/it needs no recording/i)
  })

  it('stays quiet when every word is played', async () => {
    progressReturns({ spoken: 10, speakable: 10, never_played: 0 })
    renderApp(<AudioProgress />)

    await screen.findByText(/indian audio ready/i)
    // Nothing to account for, so no sentence accounting for it.
    expect(screen.queryByText(/the other/i)).not.toBeInTheDocument()
  })
})

describe('polling', () => {
  it('asks again while words are outstanding', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const asked = progressReturns({ spoken: 50, speakable: 450 })
    renderApp(<AudioProgress />)

    await waitFor(() => expect(asked).toHaveBeenCalledTimes(1))
    await vi.advanceTimersByTimeAsync(5000)
    await waitFor(() => expect(asked.mock.calls.length).toBeGreaterThan(1))
  })

  it('stops once the last word is spoken', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    const asked = progressReturns({ spoken: 450, speakable: 450 })
    renderApp(<AudioProgress />)

    await waitFor(() => expect(asked).toHaveBeenCalledTimes(1))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(asked).toHaveBeenCalledTimes(1)
  })
})
