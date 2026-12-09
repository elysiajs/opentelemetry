import { Elysia } from 'elysia'
import { describe, expect, it, beforeEach, afterEach } from 'bun:test'
import { trace } from '@opentelemetry/api'
import {
	InMemorySpanExporter,
	SimpleSpanProcessor,
	TracerProvider
} from '@opentelemetry/sdk-trace'
import { opentelemetry } from '../src'
import { registerTracerProvider } from './test-setup'

const flushSpans = () => new Promise((r) => setTimeout(r, 150))

describe('Span header attributes (opt-in allow-list)', () => {
	let exporter: InMemorySpanExporter
	let provider: TracerProvider

	beforeEach(() => {
		trace.disable()
		exporter = new InMemorySpanExporter()
		provider = new TracerProvider({
			spanProcessors: [new SimpleSpanProcessor({ exporter })]
		})
		registerTracerProvider(provider)
	})

	afterEach(async () => {
		await provider.shutdown()
		trace.disable()
	})

	function rootSpan() {
		return exporter
			.getFinishedSpans()
			.find((s) => s.attributes['http.request.method'] !== undefined)
	}

	it('continues an incoming traceparent', async () => {
		const app = new Elysia()
			.use(opentelemetry({ serviceName: 'traceparent-continuation' }))
			.get('/r', () => 'ok')

		await app.handle(
			new Request('http://localhost/r', {
				headers: {
					traceparent:
						'00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01'
				}
			})
		)
		await flushSpans()

		const root = rootSpan()
		expect(root?.spanContext().traceId).toBe(
			'0af7651916cd43dd8448eb211c80319c'
		)
		expect(root?.parentSpanContext?.spanId).toBe('b7ad6b7169203331')
	})

	it('does not record request headers on the span by default', async () => {
		const app = new Elysia()
			.use(opentelemetry({ serviceName: 'no-headers-default' }))
			.get('/r', () => 'ok')

		await app.handle(
			new Request('http://localhost/r', {
				headers: {
					authorization: 'secret',
					'x-scanner-probe': 'junk',
					cookie: 'session=secret'
				}
			})
		)
		await flushSpans()

		const root = rootSpan()
		expect(root).toBeDefined()
		const attrs = root!.attributes
		expect(attrs['http.request.header.authorization']).toBeUndefined()
		expect(attrs['http.request.header.x-scanner-probe']).toBeUndefined()
		expect(attrs['http.request.header.cookie']).toBeUndefined()
		expect(attrs['http.request.header.user-agent']).toBeUndefined()
	})

	it('records only allow-listed request headers', async () => {
		const app = new Elysia()
			.use(
				opentelemetry({
					serviceName: 'headers-allowlist',
					headersToSpanAttributes: {
						request: ['X-Allowed', 'content-type']
					}
				})
			)
			.get('/r', () => 'ok')

		await app.handle(
			new Request('http://localhost/r', {
				headers: {
					'x-allowed': 'yes',
					'content-type': 'text/plain',
					authorization: 'bearer nope',
					'x-other': 'omit'
				}
			})
		)
		await flushSpans()

		const root = rootSpan()
		expect(root).toBeDefined()
		const attrs = root!.attributes
		expect(attrs['http.request.header.x-allowed']).toBe('yes')
		expect(attrs['http.request.header.content-type']).toBe('text/plain')
		expect(attrs['http.request.header.authorization']).toBeUndefined()
		expect(attrs['http.request.header.x-other']).toBeUndefined()
	})

	it('records all request headers when "*" wildcard is used', async () => {
		const app = new Elysia()
			.use(
				opentelemetry({
					serviceName: 'headers-wildcard',
					headersToSpanAttributes: {
						request: ['*']
					}
				})
			)
			.get('/r', () => 'ok')

		await app.handle(
			new Request('http://localhost/r', {
				headers: {
					authorization: 'Bearer tok',
					'x-custom': 'value',
					cookie: 'a=1'
				}
			})
		)
		await flushSpans()

		const root = rootSpan()
		expect(root).toBeDefined()
		const attrs = root!.attributes
		expect(attrs['http.request.header.authorization']).toBe('Bearer tok')
		expect(attrs['http.request.header.x-custom']).toBe('value')
		expect(attrs['http.request.header.cookie']).toBe('a=1')
	})

	it('records all response headers when "*" wildcard is used', async () => {
		const app = new Elysia()
			.use(
				opentelemetry({
					serviceName: 'resp-wildcard',
					headersToSpanAttributes: {
						response: ['*']
					}
				})
			)
			.onRequest(({ set }) => {
				set.headers['X-Out'] = 'seen'
				set.headers['X-Secret'] = 'also-seen'
			})
			.get('/r', () => 'ok')

		await app.handle(new Request('http://localhost/r'))
		await flushSpans()

		const root = rootSpan()
		expect(root).toBeDefined()
		const attrs = root!.attributes
		expect(attrs['http.response.header.x-out']).toBe('seen')
		expect(attrs['http.response.header.x-secret']).toBe('also-seen')
	})

	it('records http.request.header.user-agent when allow-listed', async () => {
		const app = new Elysia()
			.use(
				opentelemetry({
					serviceName: 'user-agent-allowlist',
					headersToSpanAttributes: {
						request: ['user-agent']
					}
				})
			)
			.get('/r', () => 'ok')

		await app.handle(
			new Request('http://localhost/r', {
				headers: { 'user-agent': 'regression-test-ua' }
			})
		)
		await flushSpans()

		const root = rootSpan()
		expect(root).toBeDefined()
		const attrs = root!.attributes
		expect(attrs['http.request.header.user-agent']).toBe(
			'regression-test-ua'
		)
		expect(attrs['user_agent.original']).toBe('regression-test-ua')
	})

	it('records raw Cookie header when allow-listed (http.request.cookie only with context.cookie)', async () => {
		const app = new Elysia()
			.use(
				opentelemetry({
					serviceName: 'cookie-allowlist',
					headersToSpanAttributes: {
						request: ['cookie']
					}
				})
			)
			.get('/r', () => 'ok')

		await app.handle(
			new Request('http://localhost/r', {
				headers: { cookie: 'a=1; b=2' }
			})
		)
		await flushSpans()

		const root = rootSpan()
		expect(root).toBeDefined()
		const attrs = root!.attributes
		expect(attrs['http.request.header.cookie']).toBe('a=1; b=2')
		expect(attrs['http.request.cookie']).toBeUndefined()
	})

	it('does not record cookie attributes when allow-listed but no Cookie header and no context.cookie', async () => {
		const app = new Elysia()
			.use(
				opentelemetry({
					serviceName: 'cookie-absent',
					headersToSpanAttributes: {
						request: ['cookie']
					}
				})
			)
			.get('/r', () => 'ok')

		await app.handle(new Request('http://localhost/r'))
		await flushSpans()

		const root = rootSpan()
		expect(root).toBeDefined()
		const attrs = root!.attributes
		expect(attrs['http.request.header.cookie']).toBeUndefined()
		expect(attrs['http.request.cookie']).toBeUndefined()
	})

	it('does not record response headers on the span by default', async () => {
		const app = new Elysia()
			.use(opentelemetry({ serviceName: 'no-response-headers-default' }))
			.onRequest(({ set }) => {
				set.headers['Set-Cookie'] = 'session=abc; HttpOnly'
				set.headers['X-Custom-Resp'] = 'sensitive'
			})
			.get('/r', () => 'ok')

		await app.handle(new Request('http://localhost/r'))
		await flushSpans()

		const root = rootSpan()
		expect(root).toBeDefined()
		const attrs = root!.attributes

		expect(attrs['http.response.header.set-cookie']).toBeUndefined()
		expect(attrs['http.response.header.x-custom-resp']).toBeUndefined()

		for (const key of Object.keys(attrs))
			expect(key.startsWith('http.response.header.')).toBe(false)
	})

	it('records only allow-listed response headers', async () => {
		const app = new Elysia()
			.use(
				opentelemetry({
					serviceName: 'resp-headers-allowlist',
					headersToSpanAttributes: {
						response: ['x-out']
					}
				})
			)
			.onRequest(({ set }) => {
				set.headers['X-Out'] = 'seen'
				set.headers['X-Hidden'] = 'secret'
			})
			.get('/r', () => 'ok')

		await app.handle(new Request('http://localhost/r'))
		await flushSpans()

		const root = rootSpan()
		expect(root).toBeDefined()
		const attrs = root!.attributes
		expect(attrs['http.response.header.x-out']).toBe('seen')
		expect(attrs['http.response.header.x-hidden']).toBeUndefined()
	})
})
