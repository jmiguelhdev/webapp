# utils

## Overview
Shared formatting, Argentine CBU/CVU decoding, and haptic/audio feedback utilities (`cbuHelper.ts`, `formatters.ts`).

## Interface
- `[cbuHelper.ts:CBUInfo]`: Exported interface for decoded CBU/CVU fields (`rawCBU`, `isValidLength`, `bankCode`, `bankName`, `branchCode`, `checkDigit1`, `accountNumber`, `rawAccountNumber`, `checkDigit2`, `isCVU`).
- `[cbuHelper.ts:bankDirectory]`: Exported `Record<string, string>` mapping 3-digit Argentine bank codes to bank names.
- `[cbuHelper.ts:cvuDirectory]`: Exported `Record<string, string>` mapping 8-digit PSP codes to virtual wallet names.
- `[cbuHelper.ts:CBUHelper]`: Exported helper object with `cleanDigits`, `isValidCBU`, `isValidCUIT`, `bankName`, `accountNumber`, `decode`, `formattedCBU`, and `accountDisplay`.
- `[formatters.ts:Formatters]`: Exported formatter object with `currency`, `decimal`, `currencyCompact`, `date`, `isoDate`, `parseDate`, `displayDate`, `cuit`, `dni`, and `weight`.
- `[formatters.ts:TerminalHaptics]`: Exported haptic/audio feedback object with `light`, `medium`, `heavy`, `soft`, `click`, `selection`, `success`, `warning`, and `error`.

## Invariants
- `[cbuHelper.ts:CBUHelper.cleanDigits]`: Strips all non-digit characters (`/\\D/g`) and treats falsy input as `''`.
- `[cbuHelper.ts:CBUHelper.isValidCBU]` / `[cbuHelper.ts:CBUHelper.isValidCUIT]`: Require `22` digits with valid BCRA/COELSA block 1 & block 2 check digits for CBU/CVU, and `11` digits with valid AFIP modulo-11 check digit for CUIT.
- `[cbuHelper.ts:CBUHelper.decode]`: Branch/checkDigit/account fields are `null` unless cleaned length is `22`; CVUs (`'00000'` prefix) use 8-digit `bankCode` (`0..8`) and 14-digit `rawAccountNumber` (`8..22`), whereas standard CBUs use 3-digit `bankCode` (`0..3`), `branchCode` (`3..7`), `checkDigit1` (`7..8`), `rawAccountNumber` (`8..21`), and `checkDigit2` (`21..22`).
- `[formatters.ts:Formatters.currency]` / `[formatters.ts:Formatters.decimal]` / `[formatters.ts:Formatters.currencyCompact]`: Non-finite numbers coerce to `0`.
- `[formatters.ts:Formatters.date]` / `[formatters.ts:Formatters.isoDate]`: Return `''` unless argument is a valid `Date` instance.
- `[formatters.ts:Formatters.parseDate]`: Returns `null` on empty/whitespace/invalid input (rejecting calendar rollovers such as `31/02/2026`); parses full ISO timestamps (`yyyy-MM-ddT...`) natively, matches `yyyy-MM-dd` and `dd/MM/yyyy` at local `00:00:00.000`, and falls back to `new Date(trimmed)`.
- `[formatters.ts:Formatters.cuit]`: Formats as `XX-XXXXXXXX-X` only when cleaned digits length is `11`.
- `[formatters.ts:playSubtleClick]`: Requires `typeof window !== 'undefined'` and `localStorage.getItem('iosfletes_sound_haptics') === 'true'`.
- `[formatters.ts:tryVibrate]`: Checks `navigator !== 'undefined'` and `typeof navigator.vibrate === 'function'`.

## Side Effects
- `[formatters.ts:getDecimalFormatter]`: Mutates module-level `decimalFormatters` `Map` by caching `Intl.NumberFormat` instances per decimal count.
- `[formatters.ts:playSubtleClick]`: Reads `localStorage` key `'iosfletes_sound_haptics'`, lazily creates/caches module-level `AudioContext`, resumes suspended context, and plays a Web Audio oscillator routed to `audioCtx.destination`.
- `[formatters.ts:tryVibrate]` / `[formatters.ts:TerminalHaptics]`: Triggers `navigator.vibrate(pattern)` and/or `playSubtleClick()`.

## Verification
- Run: `npm run build`
