import { Elysia } from 'elysia'
import {
	opentelemetry,
	getTracer,
	startActiveSpan,
	setAttributes,
	shouldStartNodeSDK
} from '../src'
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { trace } from '@opentelemetry/api'
import {
	InMemorySpanExporter,
	NodeTracerProvider,
	SimpleSpanProcessor
} from '@opentelemetry/sdk-trace-node'
import { req } from './test-setup'

describe('Core OpenTelemetry Plugin', () => {
	it('should start NodeSDK when the global tracer provider is still noop', () => {
		trace.disable()

		expect(shouldStartNodeSDK(trace.getTracerProvider())).toBe(true)
	})

	it('should not start NodeSDK when a delegated tracer provider is already registered', () => {
		trace.disable()
		try {
			new NodeTracerProvider().register()
			expect(shouldStartNodeSDK(trace.getTracerProvider())).toBe(false)
		} finally {
			trace.disable()
		}
	})

	describe('fetch arguments', () => {
		let exporter: InMemorySpanExporter
		let provider: NodeTracerProvider

		beforeEach(() => {
			trace.disable()
			exporter = new InMemorySpanExporter()
			provider = new NodeTracerProvider({
				spanProcessors: [new SimpleSpanProcessor(exporter)]
			})
			provider.register()
		})

		afterEach(async () => {
			trace.disable()
			await provider.shutdown()
		})

		it.each([true, false])(
			'preserves requestIP in onRequest and the handler (tracing: %p)',
			async (tracing) => {
				const hostname = '127.0.0.1'
				let onRequestIP: string | undefined
				const app = new Elysia()
					.use(
						tracing
							? opentelemetry()
							: opentelemetry({ checkIfShouldTrace: () => false })
					)
					.onRequest(({ server, request }) => {
						onRequestIP = server?.requestIP(request)?.address
					})
					.get('/', ({ server, request }) => ({
						onRequestIP,
						handlerIP: server?.requestIP(request)?.address
					}))
					.listen({ hostname, port: 0 })

				try {
					const server = app.server!
					const response = await fetch(server.url)
					expect(await response.json()).toEqual({
						onRequestIP: hostname,
						handlerIP: hostname
					})

					await provider.forceFlush()
					const spans = exporter.getFinishedSpans()
					if (tracing) {
						const root = spans.find((span) => !span.parentSpanContext)
						expect(root?.attributes).toMatchObject({
							'server.port': server.port,
							'server.address': hostname
						})
					} else expect(spans).toHaveLength(0)
				} finally {
					await app.stop()
				}
			}
		)

		it('forwards Workers env and ctx without recording a server', async () => {
			const env = {}
			const ctx = {}
			let forwarded: unknown[] = []
			const app = new Elysia()
				.wrap((fn) => (request) => fn(request, env, ctx))
				.use(opentelemetry())
				.wrap((fn) => (request, ...rest) => {
					forwarded = rest
					return fn(request, ...rest)
				})
				.get('/', () => 'ok')

			const response = await app.fetch(req('/'))
			expect(forwarded[0]).toBe(env)
			expect(forwarded[1]).toBe(ctx)
			expect(response.status).toBe(200)

			await provider.forceFlush()
			const root = exporter
				.getFinishedSpans()
				.find((span) => !span.parentSpanContext)
			expect(root).toBeDefined()
			expect(root!.attributes['server.port']).toBeUndefined()
			expect(root!.attributes['server.address']).toBeUndefined()
		})
	})

	it('should initialize plugin without options', () => {
		expect(typeof opentelemetry).toBe('function')

		const plugin = opentelemetry()
		expect(plugin).toBeDefined()
		expect(typeof plugin).toBe('object')
	})

	it('should initialize plugin with options', () => {
		expect(typeof opentelemetry).toBe('function')

		const plugin = opentelemetry({
			serviceName: 'test-service'
		})
		expect(plugin).toBeDefined()
		expect(typeof plugin).toBe('object')
	})

	it('should create tracer and start span', () => {
		const tracer = getTracer()
		expect(tracer).toBeDefined()
		expect(typeof tracer.startSpan).toBe('function')
		expect(typeof tracer.startActiveSpan).toBe('function')

		const span = tracer.startSpan('test-span')
		expect(span).toBeDefined()
		expect(span.isRecording()).toBe(true)
		span.end()
	})

	it('should start active span with callback', () => {
		let spanInCallback: any

		startActiveSpan('test-active-span', (span) => {
			spanInCallback = span
			expect(span.isRecording()).toBe(true)
			return 'test-result'
		})

		expect(spanInCallback).toBeDefined()
	})

	it('should start active span with options', () => {
		const result = startActiveSpan(
			'test-span-with-options',
			{ kind: 1 },
			(span) => {
				expect(span.isRecording()).toBe(true)
				span.setAttributes({ 'test.attribute': 'value' })
				return 'success'
			}
		)

		expect(result).toBe('success')
	})

	it('should handle async operations in active span', async () => {
		const result = await startActiveSpan('async-test', async (span) => {
			span.setAttributes({ 'async.test': true })
			await new Promise((resolve) => setTimeout(resolve, 10))
			return 'async-result'
		})

		expect(result).toBe('async-result')
	})

	it('should set attributes on current span', () => {
		const tracer = getTracer()
		const span = tracer.startSpan('attribute-test')

		const result = setAttributes({ 'test.key': 'test.value' })

		span.end()
		expect(typeof setAttributes).toBe('function')
	})

	it('should handle span errors gracefully', () => {
		let error: Error | null = null

		try {
			startActiveSpan('error-test', (span) => {
				throw new Error('Test error')
			})
		} catch (e) {
			error = e as Error
		}

		expect(error).toBeDefined()
		expect(error?.message).toBe('Test error')
	})

	it('should work with basic Elysia app', async () => {
		const testApp = new Elysia()
			.use(
				opentelemetry({
					serviceName: 'test-elysia-app'
				})
			)
			.get('/test', () => 'Hello OpenTelemetry')

		const response = await testApp.handle(req('/test'))
		expect(response.status).toBe(200)
		expect(await response.text()).toBe('Hello OpenTelemetry')
	})

	it('should complete full OpenTelemetry span lifecycle', async () => {
		let spanData: any = null
		let spanStarted = false

		const testApp = new Elysia()
			.use(
				opentelemetry({
					serviceName: 'span-lifecycle-test'
				})
			)
			.get('/lifecycle', () => {
				const span = trace.getActiveSpan()
				if (span) {
					spanStarted = span.isRecording()
					spanData = {
						traceId: span.spanContext().traceId,
						spanId: span.spanContext().spanId,
						isRecording: span.isRecording()
					}

					// Set some attributes
					span.setAttributes({
						'test.operation': 'lifecycle-test',
						'test.timestamp': Date.now()
					})

					// Add an event
					span.addEvent('test-event', {
						'event.data': 'test-data'
					})
				}
				return { lifecycle: 'complete', spanStarted }
			})

		const response = await testApp.handle(req('/lifecycle'))

		expect(response.status).toBe(200)
		const result = await response.json()
		expect(result.lifecycle).toBe('complete')
		expect(result.spanStarted).toBe(true)
		expect(spanData).toBeDefined()
		expect(spanData?.traceId).toBeDefined()
		expect(spanData?.spanId).toBeDefined()
		expect(spanData?.isRecording).toBe(true)
	})
})
