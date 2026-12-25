# How well does it hear?

The meter was tuned on 30 speakers and scored once on 30 others it had never seen.

| Condition | Trials | Median error | Within 5/min | Counting loud peaks, within 5/min |
|---|---:|---:|---:|---:|
| Clean line | 357 | 0.19 | 96.9% | 50.1% |
| Uneven counting, 5% of words missed | 357 | 0.66 | 93.0% | 40.6% |
| Noisy room (8 dB), 5% missed | 357 | 0.52 | 90.2% | 38.7% |

A trial with no answer counts as a miss.

## Where it fails

Share of trials within 5/min, by true rate:

| True rate | 70 | 85 | 100 | 110 | 120 | 140 | 160 |
|---|---:|---:|---:|---:|---:|---:|---:|
| Clean | 100% | 100% | 100% | 100% | 96% | 94% | 88% |
| Uneven | 100% | 100% | 100% | 96% | 92% | 82% | 80% |
| Noisy | 100% | 98% | 98% | 92% | 90% | 78% | 75% |

- **Very fast counting can be read at half speed.** Most large misses are 140 read as 70 or 160 read as 80. So at 80 or below the coach never says "faster". It plays the beat to follow, which is right either way. The number on screen can still be wrong.
- **Ordinary talking sometimes gets a number.** Given the same words at random gaps, it stayed silent in 75.6% of trials. The coach therefore only measures after it has asked the caller to count.

## What was measured

Real people saying "one", "two", "three" and "four", from [AudioMNIST](https://github.com/soerenab/AudioMNIST) (MIT). The recordings are single words, so the test places them at a known tempo, varies timing and loudness, adds noise, and passes the result through the phone codec. These are not recordings of people doing compressions. Breathlessness, a real handset on a floor and echo from the speaker are not covered.

## Run it

Put the clips for digits 1 to 4, takes 0 and 1, from all 60 speakers in one folder, then:

```sh
bun eval/rate.ts <folder> test
```
