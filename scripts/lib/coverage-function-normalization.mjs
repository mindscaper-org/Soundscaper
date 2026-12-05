/* SPDX-License-Identifier: AGPL-3.0-only */

import { readFileSync } from 'node:fs';
import ts from 'typescript';

export function normalizeSourceCoverage(summary, detailed, sourceForPath = readSource) {
	const normalized = normalizeDuplicateFunctionCoverage(summary, detailed, sourceForPath);
	for (const [path, file] of Object.entries(detailed)) {
		if (!summary[path] || file?.all !== true || !/\.(?:[cm]?ts|tsx)$/u.test(path)) continue;
		const [entry, ...others] = Object.entries(file.fnMap ?? {});
		if (others.length || entry?.[1].name !== '(empty-report)' || file.f?.[entry[0]] !== 0) continue;
		const source = sourceForPath(path);
		if (typeof source !== 'string') continue;
		const syntax = ts.createSourceFile(path, source, ts.ScriptTarget.Latest);
		if (syntax.statements.length === 0 || !syntax.statements.every(isErasedTypeStatement)) continue;
		// c8 retains the file even when TypeScript erases its entire body. Its
		// synthetic empty range contributes no executable code to the scope.
		const empty = { total: 0, covered: 0, skipped: 0, pct: 100 };
		normalized[path] = { ...summary[path], lines: empty, statements: empty, branches: empty, functions: empty };
	}
	return normalized;
}

function isErasedTypeStatement(statement) {
	return ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement)
		|| (ts.isImportDeclaration(statement) && statement.importClause?.isTypeOnly)
		|| (ts.isExportDeclaration(statement) && statement.isTypeOnly);
}

/**
 * c8 can map the same source function twice when Node loads its TypeScript
 * source and Chromium loads a minified chunk. The two mappings have the same
 * source span but different names and starting columns. Count that source
 * function once, with execution from either runtime.
 */
export function normalizeDuplicateFunctionCoverage(summary, detailed, sourceForPath = readSource) {
	const normalized = { ...summary };
	for (const [path, file] of Object.entries(detailed)) {
		if (!summary[path] || !file?.fnMap || !file?.f) continue;
		const generated = commentMappedExportGetters(path, file, sourceForPath);
		const portablePath = path.replaceAll('\\', '/');
		const groups = new Map();
		for (const [id, functionInfo] of Object.entries(file.fnMap)) {
			const { start, end } = functionInfo.loc;
			// Bundlers name their top-level initializer after its source path.
			// Its runtime lines still count, but it does not declare a function.
			if (start.line === 1 && start.column === 0 && /^(?:src|desktop)\//u.test(functionInfo.name)
				&& (portablePath === functionInfo.name || portablePath.endsWith(`/${functionInfo.name}`))) generated.add(id);
			if (generated.has(id)) continue;
			const key = `${start.line}:${end.line}:${end.column}`;
			const group = groups.get(key) ?? [];
			group.push({ id, name: functionInfo.name, column: start.column });
			groups.set(key, group);
		}
		let removed = generated.size;
		let removedCovered = [...generated].filter(id => file.f[id] > 0).length;
		for (const group of groups.values()) {
			if (group.length !== 2) continue;
			const alias = group.find(({ name, column }) =>
				(column === 0 && /^[A-Za-z_$][\w$]*$/u.test(name))
				|| (column === 1 && name === '<instance_members_initializer>'));
			const source = group.find(({ id }) => id !== alias?.id);
			if (!alias || !source || source.column !== (alias.column === 0 ? 7 : 10)
				|| (alias.name === '<instance_members_initializer>'
					? source.name !== alias.name : source.name.length <= 1)) continue;
			if (alias.column === 0 && alias.name.length > 1
				&& !matchesExportedDeclaration(path, sourceForPath(path), file.fnMap[source.id])) continue;
			removed += 1;
			if (file.f[alias.id] > 0 && file.f[source.id] > 0) removedCovered += 1;
		}
		if (removed === 0) continue;
		const functions = summary[path].functions;
		const total = functions.total - removed;
		const covered = functions.covered - removedCovered;
		normalized[path] = {
			...summary[path],
			functions: {
				...functions,
				total,
				covered,
				pct: total === 0 ? 100 : Math.round(10000 * covered / total) / 100,
			},
		};
	}
	return normalized;
}

function matchesExportedDeclaration(path, text, { name, loc }) {
	if (typeof text !== 'string') return false;
	const syntax = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
	const start = sourceOffset(syntax, loc.start), end = sourceOffset(syntax, loc.end);
	if (start === null || end === null) return false;
	return syntax.statements.some(statement => ts.isFunctionDeclaration(statement) && statement.body
		&& statement.name?.text === name && statement.end === end
		&& statement.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)
		&& statement.getStart(syntax) === start - 'export '.length
		&& text.slice(start - 'export '.length, start) === 'export ');
}

function sourceOffset(syntax, position) {
	const starts = syntax.getLineStarts();
	const line = starts[position.line - 1];
	if (line === undefined || position.column < 0
		|| line + position.column > (starts[position.line] ?? syntax.text.length)) return null;
	return line + position.column;
}

/**
 * tsx's CommonJS transform adds export getters that c8 maps onto the leading
 * license comment. Admit only an alias of an exported declaration whose real
 * body is also present in the report. Reading a getter never covers that body.
 */
function commentMappedExportGetters(path, file, sourceForPath) {
	const removed = new Set();
	const entries = Object.entries(file.fnMap);
	const candidates = entries.filter(([, { loc }]) => loc.start.column === 0
		&& loc.start.line === loc.end.line && loc.end.column > 0);
	if (candidates.length === 0) return removed;
	const source = sourceForPath(path);
	if (typeof source !== 'string') return removed;
	const comments = ts.getLeadingCommentRanges(source, 0) ?? [];
	if (comments.length === 0) return removed;
	const syntax = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
	const declarations = new Map(syntax.statements.filter(statement => ts.isFunctionDeclaration(statement)
		&& statement.name && statement.body
		&& statement.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword))
		.map(statement => [statement.name.text, statement]));
	for (const [id, info] of candidates) {
		const start = sourceOffset(syntax, info.loc.start), end = sourceOffset(syntax, info.loc.end);
		if (start === null || end === null || end <= start
			|| !comments.some(comment => start >= comment.pos && end <= comment.end)) continue;
		const declaration = declarations.get(info.name);
		if (!declaration) continue;
		const actualBody = entries.some(([otherId, other]) => {
			if (otherId === id || other.name !== info.name) return false;
			const otherStart = sourceOffset(syntax, other.loc.start), otherEnd = sourceOffset(syntax, other.loc.end);
			return otherStart !== null && otherStart >= declaration.getStart(syntax)
				&& otherStart <= declaration.body.getStart(syntax) && otherEnd === declaration.end;
		});
		if (actualBody) removed.add(id);
	}
	return removed;
}

function readSource(path) {
	try {
		return readFileSync(path, 'utf8');
	} catch (error) {
		if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return undefined;
		throw error;
	}
}
