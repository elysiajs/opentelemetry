import { context, propagation, trace } from '@opentelemetry/api'
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks'
import {
	CompositePropagator,
	W3CBaggagePropagator,
	W3CTraceContextPropagator
} from '@opentelemetry/core'
import type { TracerProvider } from '@opentelemetry/sdk-trace'

// Test utility to capture span data
export interface CapturedSpan {
	name?: string
	traceId: string
	spanId: string
	parentSpanId?: string
	attributes?: Record<string, any>
	events?: Array<{ name: string; attributes?: Record<string, any> }>
	status?: { code: number; message?: string }
	isRecording: boolean
}

export let capturedSpans: CapturedSpan[] = []

export const captureSpanData = (spanName?: string): CapturedSpan => {
	const span = trace.getActiveSpan()
	if (!span) throw new Error('No active span found')

	const context = span.spanContext()
	const captured: CapturedSpan = {
		name: spanName,
		traceId: context.traceId,
		spanId: context.spanId,
		isRecording: span.isRecording()
	}

	capturedSpans.push(captured)
	return captured
}

export const resetCapturedSpans = () => {
	capturedSpans = []
}

// SDK 3 removed NodeTracerProvider.register(); register the same globals it did
export const registerTracerProvider = (provider: TracerProvider) => {
	context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable())
	propagation.setGlobalPropagator(
		new CompositePropagator({
			propagators: [
				new W3CTraceContextPropagator(),
				new W3CBaggagePropagator()
			]
		})
	)
	trace.setGlobalTracerProvider(provider)
}

export const req = (path: string, options?: RequestInit) =>
	new Request(`http://localhost${path}`, options)

// Global setup for tests
import { beforeEach, afterEach } from 'bun:test'

beforeEach(() => {
	resetCapturedSpans()
})

afterEach(async () => {
	// Clean up any active spans
	trace.getActiveSpan()?.end()
	resetCapturedSpans()
})
