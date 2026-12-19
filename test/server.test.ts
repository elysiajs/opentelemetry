import { Elysia } from 'elysia'
import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { trace } from '@opentelemetry/api'
import {
	InMemorySpanExporter,
	NodeTracerProvider,
	SimpleSpanProcessor
} from '@opentelemetry/sdk-trace-node'
import { opentelemetry } from '../src'

describe('Bun server context', () => {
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
		await provider.shutdown()
		trace.disable()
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
})
