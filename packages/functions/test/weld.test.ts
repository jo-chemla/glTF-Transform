import { deepEqual, ok, strictEqual } from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, test } from 'node:test';
import { type Accessor, Document, type GLTF, getBounds, Primitive, type TypedArray } from '@gltf-transform/core';
import { weld, weldPrimitive } from '@gltf-transform/functions';
import { logger } from '@gltf-transform/test-utils';

describe('functions::weld', () => {
	test('tolerance=0', async () => {
		const doc = new Document().setLogger(logger);
		// biome-ignore format: Readability.
		const positionArray = new Float32Array([
		0, 0, 0,
		0, 0, 1,
		0, 0, -1,
		0, 0, 0,
		0, 0, 1,
		0, 0, -1
	]);
		const position = doc.createAccessor().setType('VEC3').setArray(positionArray);
		const indices = doc.createAccessor().setArray(new Uint32Array([3, 4, 5, 0, 1, 2]));
		const prim1 = doc.createPrimitive().setAttribute('POSITION', position).setMode(Primitive.Mode.TRIANGLES);
		const prim2 = doc
			.createPrimitive()
			.setIndices(indices)
			.setAttribute('POSITION', position)
			.setMode(Primitive.Mode.TRIANGLES);
		doc.createMesh().addPrimitive(prim1).addPrimitive(prim2);

		await doc.transform(weld({ overwrite: false }));

		ok(prim1.getIndices().getArray() instanceof Uint16Array, 'indices are u16');
		deepEqual(Array.from(prim1.getIndices().getArray()), [0, 1, 2, 0, 1, 2], 'indices on prim1');
		deepEqual(Array.from(prim2.getIndices().getArray()), [3, 4, 5, 0, 1, 2], 'indices on prim2');
		deepEqual(
			Array.from(prim1.getAttribute('POSITION').getArray()),
			[0, 0, 0, 0, 0, 1, 0, 0, -1],
			'vertices on prim1',
		);
		deepEqual(prim2.getAttribute('POSITION').getArray(), positionArray, 'vertices on prim2');
	});

	test('attributes', async () => {
		const doc = new Document().setLogger(logger);
		// biome-ignore format: Readability.
		const positionArray = new Uint8Array([
		0, 0, 0, // A: All A's match, weld 3
		1, 0, 0, // B: Normals differ, weld 2 B's
		0, 1, 1, // C: ❌ Colors differ, weld 2 C's
		0, 0, 0, // A:
		1, 0, 0, // B:
		0, 1, 1, // C:
		0, 0, 0, // A:
		1, 0, 0, // B: ❌
		0, 1, 1, // C:
	]);
		// biome-ignore format: Readability.
		const normalArray = new Int8Array([
		63, 63, 0,
		0, 63, 63,
		63, 0, 63,
		63, 63, 0,
		0, 63, 63,
		63, 0, 63,
		63, 63, 0,
		0, -63, 63, // ❌
		63, 0, 63,
	]);
		// biome-ignore format: Readability.
		const colorArray = new Uint8Array([
		255, 0, 0, 1,
		0, 255, 0, 1,
		0, 0, 200, 1, // ❌
		255, 0, 0, 1,
		0, 255, 0, 1,
		0, 0, 255, 1,
		255, 0, 0, 1,
		0, 255, 0, 1,
		0, 0, 255, 1,
	]);
		const position = doc.createAccessor().setType('VEC3').setArray(positionArray);
		const normal = doc.createAccessor().setType('VEC3').setArray(normalArray).setNormalized(true);
		const color = doc.createAccessor().setType('VEC4').setArray(colorArray).setNormalized(true);
		const prim = doc
			.createPrimitive()
			.setMode(Primitive.Mode.TRIANGLES)
			.setAttribute('POSITION', position)
			.setAttribute('NORMAL', normal)
			.setAttribute('COLOR_0', color);
		doc.createMesh().addPrimitive(prim);

		await doc.transform(weld());

		strictEqual(prim.isDisposed(), false, 'prim is not disposed');
		// biome-ignore format: Readability.
		deepEqual(
		Array.from(prim.getIndices()!.getArray()!),
		[
			0, 1, 2,
			0, 1, 3,
			0, 4, 3
		],
		'indices'
	);

		// biome-ignore format: Readability.
		deepEqual(
		Array.from(prim.getAttribute('POSITION')!.getArray()!),
		[
			0, 0, 0,
			1, 0, 0,
			0, 1, 1,
			0, 1, 1,
			1, 0, 0
		],
		'position'
	);
		// biome-ignore format: Readability.
		deepEqual(
		Array.from(prim.getAttribute('NORMAL')!.getArray()!),
		[
			63, 63, 0,
			0, 63, 63,
			63, 0, 63,
			63, 0, 63,
			0, -63, 63
		],
		'normal'
	);
		// biome-ignore format: Readability.
		deepEqual(
		Array.from(prim.getAttribute('COLOR_0')!.getArray()!),
		[
			255, 0, 0, 1,
			0, 255, 0, 1,
			0, 0, 200, 1,
			0, 0, 255, 1,
			0, 255, 0, 1
		],
		'color'
	);
	});

	test('u16 vs u32', async () => {
		const doc = new Document().setLogger(logger);
		const smPrim = doc
			.createPrimitive()
			.setAttribute('POSITION', createUniqueAttribute(doc, 'VEC3', 65534))
			.setMode(Primitive.Mode.TRIANGLES);
		const lgPrim = doc
			.createPrimitive()
			.setAttribute('POSITION', createUniqueAttribute(doc, 'VEC3', 65535))
			.setMode(Primitive.Mode.TRIANGLES);
		doc.createMesh().addPrimitive(smPrim).addPrimitive(lgPrim);

		await doc.transform(weld());

		// 65535 is primitive restart; use 65534 as limit.
		strictEqual(smPrim.getIndices().getArray().constructor, Uint16Array, 'u16 <= 65534');
		strictEqual(lgPrim.getIndices().getArray().constructor, Uint32Array, 'u32 > 65534');
	});

	test('modes', async () => {
		// Extracted primitive data from (unindexed) 01–06 samples:
		// https://github.com/KhronosGroup/glTF-Asset-Generator/tree/master/Output/Positive/Mesh_PrimitiveMode
		const datasetPath = path.resolve(import.meta.dirname, 'in/Mesh_PrimitiveMode_01_to_06.json');
		const dataset = JSON.parse(await fs.readFile(datasetPath, 'utf-8'));

		for (let i = 0; i < dataset.length; i++) {
			const primDef = dataset[i];
			const document = new Document().setLogger(logger);
			const position = document
				.createAccessor()
				.setArray(new Float32Array(primDef.attributes.POSITION))
				.setType('VEC3');
			const prim = document.createPrimitive().setMode(primDef.mode).setAttribute('POSITION', position);
			const mesh = document.createMesh().addPrimitive(prim);
			const node = document.createNode().setMesh(mesh);
			document.createScene().addChild(node);

			const bboxBefore = getBounds(node);
			await document.transform(weld());
			const bboxAfter = getBounds(node);

			const id = `${(i + 1).toString().padStart(2, '0')}`;
			deepEqual(bboxAfter, bboxBefore, `bbox unchanged - ${id}`);
			ok(prim.getIndices().getCount() <= primDef.indices.length, `indices - ${id}`);
		}
	});

	test('points', async () => {
		const doc = new Document().setLogger(logger);
		const positionArray = new Float32Array([0, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 0, -1]);
		const position = doc.createAccessor().setType('VEC3').setArray(positionArray);
		const prim = doc.createPrimitive().setAttribute('POSITION', position).setMode(Primitive.Mode.POINTS);
		doc.createMesh().addPrimitive(prim);

		// points can't be welded, but also shouldn't throw an error.
		await doc.transform(weld());

		strictEqual(prim.isDisposed(), false, 'prim not disposed');
		strictEqual(prim.getAttribute('POSITION').getArray().length, positionArray.length, 'prim vertices');
	});

	test('targets', async () => {
		const document = new Document().setLogger(logger);
		// biome-ignore format: Readability.
		const positionArray = new Float32Array([
		0, 0, 0,
		0, 0, 1,
		0, 0, 2,
		0, 0, 0,
		0, 0, 1,
		0, 0, 2,
		0, 0, 0,
		0, 0, 1,
		0, 0, 2
	]);
		// biome-ignore format: Readability.
		const positionTargetArray = new Float32Array([
		10, 0, 0, // ✅
		10, 0, 0,
		10, 0, 0,
		10, 0, 0, // ✅
		10, 0, 0,
		10, 0, 0,
		5, 0, 0, // ❌
		5, 0, 0,
		5, 0, 0,
	]);
		const position = document.createAccessor().setType('VEC3').setArray(positionArray);
		const positionTarget = document.createAccessor().setType('VEC3').setArray(positionTargetArray);

		const primTarget = document.createPrimitiveTarget().setAttribute('POSITION', positionTarget);
		const prim = document
			.createPrimitive()
			.setMode(Primitive.Mode.TRIANGLES)
			.setAttribute('POSITION', position)
			.addTarget(primTarget);

		document.createMesh().addPrimitive(prim);

		await document.transform(weld());

		deepEqual(prim.getIndices().getArray(), new Uint16Array([0, 1, 2, 0, 1, 2, 3, 4, 5]), 'indices');
		deepEqual(prim.getAttribute('POSITION').getArray(), positionArray.slice(9, 27), 'prim positions');
		deepEqual(
			prim.listTargets()[0].getAttribute('POSITION').getArray(),
			positionTargetArray.slice(9, 27),
			'target positions',
		);
		strictEqual(document.getRoot().listAccessors().length, 3, 'accessor count');
	});

	test('attribute layouts', async () => {
		// Each mix is welded and checked against a byte-wise, first-come reference. Mixes whose
		// elements are whole 4-byte words take the word path; the others take the byte path.
		type Mix = [string, GLTF.AccessorType, new (n: number) => TypedArray, boolean][];
		const f32 = Float32Array;
		const mixes: Record<string, Mix> = {
			'float VEC3 + VEC2': [
				['POSITION', 'VEC3', f32, false],
				['TEXCOORD_0', 'VEC2', f32, false],
			],
			'uint8 VEC4 normalized': [
				['POSITION', 'VEC3', f32, false],
				['COLOR_0', 'VEC4', Uint8Array, true],
			],
			'uint16 VEC2': [
				['POSITION', 'VEC3', f32, false],
				['TEXCOORD_0', 'VEC2', Uint16Array, true],
			],
			'uint8 VEC3 (byte path)': [
				['POSITION', 'VEC3', f32, false],
				['COLOR_0', 'VEC3', Uint8Array, true],
			],
		};

		for (const [name, mix] of Object.entries(mixes)) {
			for (const indexed of [false, true]) {
				for (const morph of [false, true]) {
					const label = `${name}, ${indexed ? 'indexed' : 'non-indexed'}${morph ? ', morph target' : ''}`;
					const document = new Document().setLogger(logger);
					const prim = createSoup(document, mix, 96, indexed, morph);
					const expected = referenceWeld(prim);
					weldPrimitive(prim);
					checkWeld(prim, expected, label);
				}
			}
		}

		// Unaligned uint8 VEC4 (whole words, but at an odd byte offset): byte path.
		const document = new Document().setLogger(logger);
		const prim = createSoup(document, mixes['uint8 VEC4 normalized'], 96, false, false);
		const color = prim.getAttribute('COLOR_0')!;
		const unaligned = new Uint8Array(new ArrayBuffer(color.getArray()!.byteLength + 1), 1);
		unaligned.set(color.getArray()!);
		color.setArray(unaligned);
		const expected = referenceWeld(prim);
		weldPrimitive(prim);
		checkWeld(prim, expected, 'unaligned uint8 VEC4');
	});

	test('no side effects', async () => {
		const document = new Document().setLogger(logger);
		const attributeA = document.createAccessor().setType('VEC3').setArray(new Float32Array(9));
		attributeA.clone();

		await document.transform(weld());

		strictEqual(document.getRoot().listAccessors().length, 2, 'skips prune and dedup');
	});
});

/* UTILITIES */

/** Triangle soup over a few distinct vertices, so some vertices are duplicates and some differ in one attribute. */
function createSoup(
	document: Document,
	mix: [string, GLTF.AccessorType, new (n: number) => TypedArray, boolean][],
	count: number,
	indexed: boolean,
	morph: boolean,
): Primitive {
	let seed = 1;
	const rand = (n: number) => (seed = (seed * 1664525 + 1013904223) >>> 0) % n;
	const ids = Array.from({ length: count }, () => rand(16));
	const prim = document.createPrimitive();
	for (const [semantic, type, ArrayType, normalized] of mix) {
		const attribute = document.createAccessor().setType(type).setNormalized(normalized);
		const elementSize = attribute.getElementSize();
		const array = new ArrayType(count * elementSize);
		for (let i = 0; i < count; i++) {
			const variant = semantic === 'POSITION' ? 0 : rand(4) === 0 ? 1 : 0; // Differs in this attribute only.
			for (let j = 0; j < elementSize; j++) array[i * elementSize + j] = ids[i] * 3 + j + variant * 50;
		}
		prim.setAttribute(semantic, attribute.setArray(array));
	}
	if (indexed) {
		const indices = new Uint32Array(count + 24).map(() => rand(count)); // Some vertices unused.
		prim.setIndices(document.createAccessor().setArray(indices));
	}
	if (morph) {
		const array = new Float32Array(count * 3);
		for (let i = 0; i < count; i++) array.fill(rand(8) === 0 ? 1 : 0, i * 3, i * 3 + 3);
		const target = document.createAccessor().setType('VEC3').setArray(array);
		prim.addTarget(document.createPrimitiveTarget().setAttribute('POSITION', target));
	}
	document.createMesh().addPrimitive(prim);
	return prim;
}

interface WeldResult {
	indices: number[];
	attributes: TypedArray[];
}

/** Byte-wise weld: vertices numbered in the order they are first seen. */
function referenceWeld(prim: Primitive): WeldResult {
	const accessors = [...prim.listAttributes(), ...prim.listTargets().flatMap((t) => t.listAttributes())];
	const count = prim.getAttribute('POSITION')!.getCount();
	const srcIndices = prim.getIndices()?.getArray() ?? Array.from({ length: count }, (_, i) => i);
	const keyOf = (v: number) =>
		accessors
			.map((a) => {
				const array = a.getArray()!;
				const byteStride = a.getElementSize() * a.getComponentSize();
				const u8 = new Uint8Array(array.buffer, array.byteOffset + v * byteStride, byteStride);
				return Array.from(u8).join(',');
			})
			.join('|');
	const seen = new Map<string, number>();
	const firstSource: number[] = [];
	const indices = Array.from(srcIndices, (v) => {
		const key = keyOf(v);
		if (!seen.has(key)) {
			seen.set(key, firstSource.length);
			firstSource.push(v);
		}
		return seen.get(key)!;
	});
	const attributes = accessors.map((a) => {
		const array = a.getArray()!;
		const elementSize = a.getElementSize();
		const out = new (array.constructor as new (n: number) => TypedArray)(firstSource.length * elementSize);
		firstSource.forEach((v, i) => out.set(array.subarray(v * elementSize, (v + 1) * elementSize), i * elementSize));
		return out;
	});
	return { indices, attributes };
}

function checkWeld(prim: Primitive, expected: WeldResult, label: string): void {
	const accessors = [...prim.listAttributes(), ...prim.listTargets().flatMap((t) => t.listAttributes())];
	deepEqual(Array.from(prim.getIndices()!.getArray()!), expected.indices, `${label}: indices`);
	ok(prim.getAttribute('POSITION')!.getCount() < expected.indices.length, `${label}: has duplicates`);
	accessors.forEach((accessor, i) => {
		deepEqual(accessor.getArray(), expected.attributes[i], `${label}: attribute ${i}`);
	});
}

function createUniqueAttribute(document: Document, type: GLTF.AccessorType, count: number): Accessor {
	const attribute = document.createAccessor().setType(type);
	const elementSize = attribute.getElementSize();
	const array = new Float32Array(count * elementSize);

	for (let i = 0; i < count; i++) {
		for (let j = 0; j < elementSize; j++) {
			array[i * elementSize + j] = i;
		}
	}

	return attribute.setArray(array);
}
