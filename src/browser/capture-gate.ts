export interface CaptureOnset {
  resultStarted: boolean
  capturing: boolean
  userAccepted: boolean
  userFrame: boolean
  speaking: boolean
}

export function shouldAcceptUserOnset({
  resultStarted,
  capturing,
  userAccepted,
  userFrame,
  speaking,
}: CaptureOnset): boolean {
  const userOnset = speaking && capturing && userFrame && !userAccepted
  return (resultStarted && (!speaking || userFrame)) || userOnset
}

export function shouldRejectEchoUtterance(completed: boolean, hasUserSignal: boolean, speaking: boolean): boolean {
  return completed && speaking && !hasUserSignal
}
