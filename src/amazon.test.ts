import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Browser } from 'puppeteer-core'
import tar from 'tar-stream'
import Amazon, { extractKindleMetadata } from './amazon'

type LoginStage = 'landing' | 'email' | 'password' | 'mfa' | 'library'

interface FakeAmazonLoginPageOptions {
  hasContinue?: boolean
  requireMfa?: boolean
}

class FakeAmazonLoginPage {
  public waitForNavigationOptions: { waitUntil?: string }[] = []
  public unsynchronizedActions: string[] = []
  private currentUrl = 'about:blank'
  private stage: LoginStage = 'landing'
  private navigationResolver?: () => void

  constructor(private options: FakeAmazonLoginPageOptions = {}) {}

  public goto(): Promise<void> {
    this.currentUrl = 'https://read.amazon.co.jp/landing'
    this.stage = 'landing'
    return Promise.resolve()
  }

  public url(): string {
    return this.currentUrl
  }

  public title(): Promise<string> {
    return Promise.resolve('Amazon Sign-In')
  }

  public waitForNavigation(options?: { waitUntil?: string }): Promise<void> {
    this.waitForNavigationOptions.push(options ?? {})
    return new Promise((resolve) => {
      this.navigationResolver = resolve
    })
  }

  private navigate(label: string, url: string, stage: LoginStage): void {
    if (this.navigationResolver) {
      const resolve = this.navigationResolver
      this.navigationResolver = undefined
      this.currentUrl = url
      this.stage = stage
      resolve()
      return
    }

    this.unsynchronizedActions.push(label)
    this.currentUrl = url
    this.stage = stage
  }

  public waitForSelector(selector: string): Promise<Record<string, unknown>> {
    if (selector === 'button#top-sign-in-btn') {
      return Promise.resolve({
        click: () => {
          this.navigate(
            'top sign-in',
            'https://www.amazon.co.jp/ap/signin',
            'email'
          )
          return Promise.resolve()
        },
      })
    }

    if (selector === 'div#authportal-center-section') {
      return Promise.resolve({})
    }

    if (selector === 'input#ap_email') {
      return Promise.resolve({
        click: () => Promise.resolve(),
        type: () => {
          if (this.options.hasContinue === false) this.stage = 'password'
          return Promise.resolve()
        },
      })
    }

    if (selector === 'input#continue') {
      return this.options.hasContinue === false
        ? Promise.reject(new Error('continue button not shown'))
        : Promise.resolve({
            click: () => {
              this.navigate(
                'continue',
                'https://www.amazon.co.jp/ap/signin',
                'password'
              )
              return Promise.resolve()
            },
          })
    }

    if (selector === 'input#ap_password') {
      return this.stage === 'password'
        ? Promise.resolve({
            click: () => Promise.resolve(),
            type: () => Promise.resolve(),
          })
        : Promise.reject(new Error(`password requested at ${this.stage}`))
    }

    if (selector === 'input#auth-mfa-otpcode') {
      return Promise.resolve({ type: () => Promise.resolve() })
    }

    return selector === 'input#auth-signin-button'
      ? Promise.resolve({
          click: () => {
            this.navigate(
              'MFA submit',
              'https://read.amazon.co.jp/kindle-library',
              'library'
            )
            return Promise.resolve()
          },
        })
      : Promise.reject(new Error(`unexpected selector: ${selector}`))
  }

  public click(selector: string): Promise<void> {
    if (selector !== 'input#signInSubmit') {
      return Promise.reject(new Error(`unexpected click: ${selector}`))
    }
    const requireMfa = this.options.requireMfa === true
    this.navigate(
      'password submit',
      requireMfa
        ? 'https://www.amazon.co.jp/ap/mfa'
        : 'https://read.amazon.co.jp/kindle-library',
      requireMfa ? 'mfa' : 'library'
    )
    return Promise.resolve()
  }

  public readonly cdpMethods: string[] = []

  public createCDPSession() {
    return Promise.resolve({
      send: (method: string) => {
        this.cdpMethods.push(method)
        return Promise.resolve()
      },
    })
  }

  public evaluate(): Promise<void> {
    return Promise.resolve()
  }

  public close(): Promise<void> {
    return Promise.resolve()
  }
}

function createAmazon(
  page: FakeAmazonLoginPage,
  options: { otpSecret?: string } = {}
): Amazon {
  const browser = {
    newPage: () => Promise.resolve(page),
    cookies: () => Promise.resolve([]),
  } as unknown as Browser

  return new Amazon({
    browser,
    username: 'test@example.com',
    password: 'password',
    otpSecret: options.otpSecret,
    cookiePath: '/tmp/kindle-booklog-amazon-test-cookie.json',
    isIgnoreCookie: true,
  })
}

async function withoutLoginDelays(action: () => Promise<void>): Promise<void> {
  const originalSetTimeout = setTimeout
  globalThis.setTimeout = ((callback: () => void) => {
    queueMicrotask(callback)
    return 0 as unknown as NodeJS.Timeout
  }) as typeof setTimeout

  try {
    await action()
  } finally {
    globalThis.setTimeout = originalSetTimeout
  }
}

async function assertSynchronizedLogin(
  page: FakeAmazonLoginPage,
  amazon: Amazon,
  expectedNavigationCount: number
): Promise<void> {
  await withoutLoginDelays(() => amazon.login())
  assert.deepEqual(page.unsynchronizedActions, [])
  assert.equal(page.waitForNavigationOptions.length, expectedNavigationCount)
  assert.deepEqual(
    page.waitForNavigationOptions,
    Array.from({ length: expectedNavigationCount }, () => ({
      waitUntil: 'domcontentloaded',
    }))
  )
}

test('Amazon の全ログイン遷移で navigation 待機を先に登録する', async () => {
  const page = new FakeAmazonLoginPage()
  const amazon = createAmazon(page)

  await assertSynchronizedLogin(page, amazon, 3)
}).catch((error: unknown) => {
  throw error
})

test('Amazon の Continue がない場合もパスワード送信を同期する', async () => {
  const page = new FakeAmazonLoginPage({ hasContinue: false })
  const amazon = createAmazon(page)

  await assertSynchronizedLogin(page, amazon, 2)
}).catch((error: unknown) => {
  throw error
})

test('Amazon の MFA 送信まで全 navigation を同期する', async () => {
  const page = new FakeAmazonLoginPage({ requireMfa: true })
  const amazon = createAmazon(page, {
    otpSecret: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP',
  })

  await assertSynchronizedLogin(page, amazon, 4)
}).catch((error: unknown) => {
  throw error
})

test('Amazon ログインはパスキーのネイティブダイアログを抑止する', async () => {
  const page = new FakeAmazonLoginPage()

  await withoutLoginDelays(() => createAmazon(page).login())

  assert.deepEqual(page.cdpMethods, ['WebAuthn.enable'])
}).catch((error: unknown) => {
  throw error
})

test('getBookPercentageRead は goto 失敗時に waitForResponse を未処理 reject にしない', async () => {
  const page = {
    goto: () => Promise.reject(new Error('goto failed')),
    close: () => Promise.resolve(),
    // goto 失敗後に reject する（catch がなければ未処理の reject になる）
    waitForResponse: () =>
      new Promise((_resolve, reject) => {
        setTimeout(() => {
          reject(new Error('response timeout'))
        }, 5)
      }),
  }
  const browser = { newPage: () => Promise.resolve(page) } as unknown as Browser
  const amazon = new Amazon({
    browser,
    username: 'test@example.com',
    password: 'password',
    cookiePath: '/tmp/kindle-booklog-amazon-test-cookie.json',
    isIgnoreCookie: true,
  })

  const unhandled: unknown[] = []
  const onUnhandled = (reason: unknown) => {
    unhandled.push(reason)
  }
  process.on('unhandledRejection', onUnhandled)
  try {
    await assert.rejects(
      amazon.getBookPercentageRead({
        webReaderUrl: 'https://example.com',
      } as never),
      /goto failed/
    )
    await new Promise((resolve) => setTimeout(resolve, 30))
    assert.deepEqual(unhandled, [])
  } finally {
    process.off('unhandledRejection', onUnhandled)
  }
}).catch((error: unknown) => {
  throw error
})

function packTar(files: Record<string, string>): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const pack = tar.pack()
    const chunks: Buffer[] = []
    pack.on('data', (chunk: unknown) => {
      chunks.push(chunk as Buffer)
    })
    pack.on('error', reject)
    pack.on('end', () => {
      resolve(Buffer.concat(chunks))
    })
    for (const [name, content] of Object.entries(files)) {
      pack.entry({ name }, content)
    }
    pack.finalize()
  })
}

test('extractKindleMetadata は metadata.json をパースして返す', async () => {
  const tarball = await packTar({
    'other.json': '{}',
    'metadata.json': JSON.stringify({ lastPositionId: 100 }),
  })
  assert.deepEqual(await extractKindleMetadata(tarball), {
    lastPositionId: 100,
  })
}).catch((error: unknown) => {
  throw error
})

test('extractKindleMetadata は不正な JSON を reject する', async () => {
  const tarball = await packTar({ 'metadata.json': '{not json' })
  await assert.rejects(extractKindleMetadata(tarball), SyntaxError)
}).catch((error: unknown) => {
  throw error
})

test('extractKindleMetadata は metadata.json の欠落を reject する', async () => {
  const tarball = await packTar({ 'other.json': '{}' })
  await assert.rejects(extractKindleMetadata(tarball), {
    message: 'metadata.json not found',
  })
}).catch((error: unknown) => {
  throw error
})

test('extractKindleMetadata は壊れた archive を reject する', async () => {
  await assert.rejects(extractKindleMetadata(Buffer.alloc(512, 'x')), {
    message:
      'Invalid tar header. Maybe the tar is corrupted or it needs to be gunzipped?',
  })
}).catch((error: unknown) => {
  throw error
})

test('読書進捗は位置と計算結果が有効な場合だけ返す', async () => {
  async function percentage(
    metadata: unknown,
    startingPosition: string | null
  ): Promise<number> {
    const pack = tar.pack()
    pack.entry({ name: 'metadata.json' }, JSON.stringify(metadata))
    pack.finalize()
    const chunks: Buffer[] = []
    for await (const chunk of pack) {
      chunks.push(chunk as Buffer)
    }
    const url = new URL('https://read.amazon.co.jp/renderer/render')
    if (startingPosition !== null)
      url.searchParams.set('startingPosition', startingPosition)
    const response = {
      url: () => url.href,
      buffer: () => Promise.resolve(Buffer.concat(chunks)),
    }
    const page = {
      waitForResponse: () => Promise.resolve(response),
      goto: () => Promise.resolve(),
      close: () => Promise.resolve(),
    }
    const browser = {
      newPage: () => Promise.resolve(page),
    } as unknown as Browser
    const amazon = new Amazon({
      browser,
      username: 'test@example.com',
      password: 'password',
      isIgnoreCookie: true,
    })
    return amazon.getBookPercentageRead({
      webReaderUrl: 'https://example.com',
    } as never)
  }

  assert.equal(await percentage({ lastPositionId: 100 }, '99'), 99)
  assert.equal(
    await percentage({ firstPositionId: 10, lastPositionId: 100 }, '40'),
    50
  )
  for (const [metadata, position] of [
    [{}, '0'],
    [{ lastPositionId: 0 }, '0'],
    [{ lastPositionId: '100' }, '0'],
    [{ lastPositionId: -1 }, '0'],
    [{ firstPositionId: '1', lastPositionId: 100 }, '0'],
    [{ firstPositionId: -1, lastPositionId: 100 }, '0'],
    [{ lastPositionId: 100 }, null],
    [{ lastPositionId: 100 }, ''],
    [{ lastPositionId: 100 }, 'NaN'],
    [{ lastPositionId: 100 }, 'Infinity'],
    [{ lastPositionId: 100 }, '-1'],
    [{ lastPositionId: 100 }, '101'],
    [{ firstPositionId: 1e308, lastPositionId: 1e308 }, '1e308'],
  ] as const) {
    await assert.rejects(percentage(metadata, position), TypeError)
  }
}).catch((error: unknown) => {
  throw error
})

test('getBookPercentageRead は失敗を繰り返しても開いている page を残さない', async () => {
  let openPages = 0
  const browser = {
    newPage: () => {
      openPages++
      return Promise.resolve({
        goto: () => Promise.reject(new Error('goto failed')),
        waitForResponse: () => new Promise(() => undefined),
        close: () => {
          openPages--
          return Promise.resolve()
        },
      })
    },
  } as unknown as Browser
  const amazon = new Amazon({
    browser,
    username: 'test@example.com',
    password: 'password',
    cookiePath: '/tmp/kindle-booklog-amazon-test-cookie.json',
    isIgnoreCookie: true,
  })

  for (let i = 0; i < 3; i++) {
    await assert.rejects(
      amazon.getBookPercentageRead({
        webReaderUrl: 'https://example.com',
      } as never),
      /goto failed/
    )
  }
  assert.equal(openPages, 0)
}).catch((error: unknown) => {
  throw error
})
