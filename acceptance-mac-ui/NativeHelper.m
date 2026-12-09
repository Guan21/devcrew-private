#import <Foundation/Foundation.h>
#import <ApplicationServices/ApplicationServices.h>
#include <libproc.h>
#include <sys/proc_info.h>
#include <sys/stat.h>
#include <unistd.h>
#include <pwd.h>

static pid_t target;
static uint64_t startSec, startUsec;
static BOOL bound;
static AXUIElementRef pickerWindow;
static void Fail(NSString *message) { @throw [NSException exceptionWithName:@"NativeDialogGuard" reason:message userInfo:nil]; }
static void Gate(void) {
  NSDictionary *e = NSProcessInfo.processInfo.environment;
  if (![e[@"GITHUB_ACTIONS"] isEqual:@"true"] || ![e[@"RUNNER_OS"] isEqual:@"macOS"] || ![e[@"ORCA_DISPOSABLE_NATIVE_UI"] isEqual:@"1"]) Fail(@"Only an explicitly enabled disposable macOS Actions runner may use native input");
}
static NSDictionary *Check(void) {
  Gate();
  struct proc_bsdinfo info = {0};
  int n = proc_pidinfo(target, PROC_PIDTBSDINFO, 0, &info, sizeof(info));
  if (target <= 1 || n != sizeof(info) || info.pbi_pid != target || info.pbi_ppid != getppid() || info.pbi_uid != geteuid() || (info.pbi_flags & PROC_FLAG_INEXIT)) Fail(@"Target must remain a live same-uid direct child of this helper's Node parent");
  if (bound && (info.pbi_start_tvsec != startSec || info.pbi_start_tvusec != startUsec)) Fail(@"Target start identity changed");
  return @{@"pid":@(target), @"ppid":@(info.pbi_ppid), @"uid":@(info.pbi_uid), @"startSec":[NSString stringWithFormat:@"%llu", info.pbi_start_tvsec], @"startUsec":[NSString stringWithFormat:@"%llu", info.pbi_start_tvusec], @"axTrusted":@(AXIsProcessTrusted())};
}
static id Attr(AXUIElementRef el, CFStringRef name) {
  CFTypeRef value = NULL;
  if (AXUIElementCopyAttributeValue(el, name, &value) != kAXErrorSuccess || !value) return nil;
  return CFBridgingRelease(value);
}
static NSString *Text(id value) { return [value isKindOfClass:NSString.class] ? value : @""; }
static NSArray *Actions(AXUIElementRef el) {
  CFArrayRef values = NULL;
  if (AXUIElementCopyActionNames(el, &values) != kAXErrorSuccess || !values) return @[];
  id array = CFBridgingRelease(values);
  NSMutableArray *names = NSMutableArray.new;
  if ([array isKindOfClass:NSArray.class]) for (id name in array) if ([name isKindOfClass:NSString.class] && names.count < 128) [names addObject:name];
  return names;
}
static NSDictionary *Writable(AXUIElementRef el) {
  NSMutableDictionary *result = NSMutableDictionary.new;
  for (NSString *name in @[@"AXSelected", @"AXSelectedRows", @"AXSelectedChildren", @"AXValue", @"AXURL", @"AXFocused"]) {
    Boolean writable = false;
    AXError status = AXUIElementIsAttributeSettable(el, (__bridge CFStringRef)name, &writable);
    result[name] = @{@"status":@(status), @"settable":@(status == kAXErrorSuccess && writable)};
  }
  return result;
}
static NSString *URLText(id value) {
  if ([value isKindOfClass:NSURL.class]) return [(NSURL *)value absoluteString] ?: @"";
  return Text(value);
}
static BOOL NativeDialog(NSDictionary *node) {
  if ([node[@"ownerPid"] intValue] != target || [node[@"readOnlyForeign"] boolValue]) return NO;
  return [node[@"role"] isEqual:@"AXSheet"] || [node[@"role"] isEqual:@"AXDialog"] || [node[@"subrole"] containsString:@"Dialog"];
}
static NSDictionary *OwnerMetadata(pid_t pid) {
  NSMutableDictionary *result = [@{@"pid":@(pid), @"verified":@NO} mutableCopy];
  if (pid <= 1) return result;
  struct proc_bsdinfo info = {0};
  int count = proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, sizeof(info));
  if (count == sizeof(info) && info.pbi_pid == pid) {
    result[@"verified"] = @YES;
    result[@"ppid"] = @(info.pbi_ppid);
    result[@"uid"] = @(info.pbi_uid);
    result[@"startSec"] = [NSString stringWithFormat:@"%llu", info.pbi_start_tvsec];
    result[@"startUsec"] = [NSString stringWithFormat:@"%llu", info.pbi_start_tvusec];
    char image[PROC_PIDPATHINFO_MAXSIZE] = {0};
    if (proc_pidpath(pid, image, sizeof(image)) > 0) result[@"image"] = [NSString stringWithUTF8String:image] ?: @"";
  }
  return result;
}
static void Walk(AXUIElementRef el, NSInteger parent, NSUInteger depth, NSMutableArray *nodes, NSMutableSet *seen) {
  if (depth > 22 || nodes.count >= 6000) Fail(@"Native AX tree exceeded bounded traversal");
  NSValue *key = [NSValue valueWithPointer:el];
  if ([seen containsObject:key]) return;
  [seen addObject:key];
  pid_t actual = -1;
  AXError pidStatus = AXUIElementGetPid(el, &actual);
  BOOL foreign = pidStatus != kAXErrorSuccess || actual != target;
  NSUInteger index = nodes.count;
  NSMutableDictionary *node = [@{@"element":(__bridge id)el, @"index":@(index), @"parent":@(parent), @"depth":@(depth), @"ownerPid":@(actual), @"axPidStatus":@(pidStatus), @"readOnlyForeign":@(foreign), @"actionEligible":@(!foreign), @"role":Text(Attr(el, kAXRoleAttribute)), @"subrole":Text(Attr(el, kAXSubroleAttribute)), @"title":Text(Attr(el, kAXTitleAttribute)), @"description":Text(Attr(el, kAXDescriptionAttribute)), @"value":Text(Attr(el, kAXValueAttribute)), @"enabled":Attr(el, kAXEnabledAttribute) ?: @YES, @"focused":Attr(el, kAXFocusedAttribute) ?: @NO} mutableCopy];
  if (!foreign) {
    node[@"actions"] = Actions(el);
    node[@"settable"] = Writable(el);
    node[@"url"] = URLText(Attr(el, kAXURLAttribute));
    id selected = Attr(el, kAXSelectedAttribute);
    node[@"selected"] = [selected isKindOfClass:NSNumber.class] ? selected : NSNull.null;
    id selectedChildren = Attr(el, kAXSelectedChildrenAttribute);
    node[@"selectedChildrenCount"] = [selectedChildren isKindOfClass:NSArray.class] ? @([selectedChildren count]) : NSNull.null;
    id rows = Attr(el, kAXRowsAttribute), columns = Attr(el, kAXColumnsAttribute);
    node[@"rowsCount"] = [rows isKindOfClass:NSArray.class] ? @([rows count]) : NSNull.null;
    node[@"columnsCount"] = [columns isKindOfClass:NSArray.class] ? @([columns count]) : NSNull.null;
  }
  [nodes addObject:node];
  if (foreign) {
    node[@"deniedReason"] = @"FOREIGN_AX_OWNER_SKIPPED";
    node[@"ownerMetadata"] = OwnerMetadata(actual);
    // Read the boundary node only; renderer/XPC subtrees receive no traversal or action authority.
    return;
  }
  id children = Attr(el, kAXChildrenAttribute);
  if ([children isKindOfClass:NSArray.class]) for (id child in children) Walk((__bridge AXUIElementRef)child, index, depth + 1, nodes, seen);
}
static NSArray *Tree(void) {
  Check();
  if (!AXIsProcessTrusted()) Fail(@"Accessibility access is unavailable; no prompt or authorization bypass attempted");
  AXUIElementRef app = AXUIElementCreateApplication(target);
  AXUIElementSetMessagingTimeout(app, 2);
  id windows = Attr(app, kAXWindowsAttribute);
  NSMutableArray *nodes = NSMutableArray.new;
  NSMutableSet *seen = NSMutableSet.new;
  if ([windows isKindOfClass:NSArray.class]) for (id window in windows) Walk((__bridge AXUIElementRef)window, -1, 0, nodes, seen);
  CFRelease(app);
  return nodes;
}
static BOOL Inside(NSArray *nodes, NSDictionary *node, NSDictionary *root) {
  NSInteger current = [node[@"index"] integerValue], wanted = [root[@"index"] integerValue];
  while (current >= 0) { if (current == wanted) return YES; current = [nodes[current][@"parent"] integerValue]; }
  return NO;
}
static BOOL ExactText(NSDictionary *node, NSString *text) {
  return [node[@"title"] isEqual:text] || [node[@"description"] isEqual:text] || [node[@"value"] isEqual:text];
}
static NSArray *Descendants(NSArray *nodes, NSDictionary *root) {
  NSPredicate *p = [NSPredicate predicateWithBlock:^BOOL(id node, NSDictionary *_) { return Inside(nodes, node, root); }];
  return [nodes filteredArrayUsingPredicate:p];
}
static NSDictionary *Unique(NSArray *matches, NSString *label) {
  if (matches.count != 1) Fail([NSString stringWithFormat:@"Expected one %@, observed %lu", label, matches.count]);
  return matches.firstObject;
}
static NSDictionary *FindDialog(NSArray *nodes, NSString *text, BOOL picker) {
  NSMutableArray *matches = NSMutableArray.new;
  for (NSDictionary *root in nodes) {
    if (!NativeDialog(root)) continue;
    NSArray *children = Descendants(nodes, root);
    BOOL match = NO;
    if (picker) {
      BOOL fileUI = NO, choose = NO;
      for (NSDictionary *n in children) {
        if ([@[@"AXBrowser", @"AXOutline", @"AXTable"] containsObject:n[@"role"]]) fileUI = YES;
        if ([n[@"role"] isEqual:@"AXButton"] && [@[@"Open", @"Choose", @"Choose Folder", @"Select Folder"] containsObject:n[@"title"]]) choose = YES;
      }
      match = fileUI && choose;
    } else for (NSDictionary *n in children) if (ExactText(n, text)) { match = YES; break; }
    if (match) [matches addObject:root];
  }
  // A sheet nested in its dialog window is one native dialog, keep its deepest matching root.
  NSMutableArray *deepest = NSMutableArray.new;
  for (NSDictionary *candidate in matches) {
    BOOL ancestor = NO;
    for (NSDictionary *other in matches) if (candidate != other && Inside(nodes, other, candidate)) { ancestor = YES; break; }
    if (!ancestor) [deepest addObject:candidate];
  }
  return Unique(deepest, picker ? @"native file picker" : @"native matching dialog");
}
static void Press(NSDictionary *node) {
  Check();
  if ([node[@"ownerPid"] intValue] != target || [node[@"readOnlyForeign"] boolValue]) Fail(@"Foreign AX nodes are read-only diagnostics, never input targets");
  if (![node[@"role"] isEqual:@"AXButton"] || ![node[@"enabled"] boolValue]) Fail(@"Native button unavailable");
  AXUIElementRef el = (__bridge AXUIElementRef)node[@"element"];
  pid_t pid;
  if (AXUIElementGetPid(el, &pid) != kAXErrorSuccess || pid != target) Fail(@"Button owner changed");
  if (AXUIElementPerformAction(el, kAXPressAction) != kAXErrorSuccess) Fail(@"Native AX press failed");
}
static void CheckKeyboardFocus(void) {
  Check();
  if (!pickerWindow) Fail(@"Keyboard input requires the exact bound picker window");
  AXUIElementRef system = AXUIElementCreateSystemWide();
  id focusedApp = Attr(system, kAXFocusedApplicationAttribute);
  CFRelease(system);
  pid_t pid = -1;
  if (!focusedApp || AXUIElementGetPid((__bridge AXUIElementRef)focusedApp, &pid) != kAXErrorSuccess || pid != target || ![Attr((__bridge AXUIElementRef)focusedApp, kAXFrontmostAttribute) boolValue]) Fail(@"Frontmost application differs from the pinned native target");
  id focused = Attr((__bridge AXUIElementRef)focusedApp, kAXFocusedWindowAttribute);
  BOOL scoped = NO;
  for (int depth = 0; focused && depth < 24; depth++) {
    AXUIElementRef el = (__bridge AXUIElementRef)focused;
    if (AXUIElementGetPid(el, &pid) != kAXErrorSuccess || pid != target) Fail(@"Focused window ancestry crossed a process boundary");
    if (CFEqual(el, pickerWindow)) { scoped = YES; break; }
    focused = Attr(el, kAXParentAttribute);
  }
  if (!scoped) Fail(@"Focused window is outside the exact native picker ancestry");
}
static void Key(CGKeyCode code, CGEventFlags flags, BOOL systemKeyboard) {
  CheckKeyboardFocus();
  CGEventRef down = CGEventCreateKeyboardEvent(NULL, code, true), up = CGEventCreateKeyboardEvent(NULL, code, false);
  if (!down || !up) Fail(@"Unable to create guarded native keyboard event");
  CGEventSetFlags(down, flags); CGEventSetFlags(up, flags);
  CheckKeyboardFocus();
  if (systemKeyboard) CGEventPost(kCGHIDEventTap, down); else CGEventPostToPid(target, down);
  CheckKeyboardFocus();
  if (systemKeyboard) CGEventPost(kCGHIDEventTap, up); else CGEventPostToPid(target, up);
  CFRelease(down); CFRelease(up);
}
static NSArray *Diagnostics(NSArray *nodes) {
  NSMutableArray *rows = NSMutableArray.new;
  for (NSDictionary *node in nodes) { NSMutableDictionary *copy = node.mutableCopy; [copy removeObjectForKey:@"element"]; [rows addObject:copy]; }
  return rows;
}
static void Diagnostic(NSString *phase) {
  AXUIElementRef system = AXUIElementCreateSystemWide();
  id app = Attr(system, kAXFocusedApplicationAttribute);
  CFRelease(system);
  pid_t frontPid = -1, windowPid = -1;
  if (app) AXUIElementGetPid((__bridge AXUIElementRef)app, &frontPid);
  id window = app ? Attr((__bridge AXUIElementRef)app, kAXFocusedWindowAttribute) : nil;
  if (window) AXUIElementGetPid((__bridge AXUIElementRef)window, &windowPid);
  NSDictionary *record = @{@"phase":phase, @"frontmostPid":@(frontPid), @"focusedWindowPid":@(windowPid), @"focusedWindowRole":window ? Text(Attr((__bridge AXUIElementRef)window, kAXRoleAttribute)) : @"", @"rows":Diagnostics(Tree())};
  NSData *json = [NSJSONSerialization dataWithJSONObject:record options:0 error:nil];
  if (json) { fwrite(json.bytes, 1, json.length, stderr); fputc('\n', stderr); }
}
static void FocusPicker(NSArray *nodes, NSDictionary *picker) {
  Check();
  NSDictionary *window = picker;
  while ([window[@"parent"] integerValue] >= 0) window = nodes[[window[@"parent"] integerValue]];
  if (![window[@"role"] isEqual:@"AXWindow"] || [window[@"ownerPid"] intValue] != target || [window[@"readOnlyForeign"] boolValue]) Fail(@"Native picker has no exact same-process app window ancestry");
  pickerWindow = (__bridge AXUIElementRef)window[@"element"];
  CFRetain(pickerWindow);
  AXUIElementRef app = AXUIElementCreateApplication(target);
  Boolean writable = false;
  Check();
  if (AXUIElementIsAttributeSettable(app, kAXFrontmostAttribute, &writable) != kAXErrorSuccess || !writable || AXUIElementSetAttributeValue(app, kAXFrontmostAttribute, kCFBooleanTrue) != kAXErrorSuccess) Fail(@"Unable to establish frontmost state for the exact native picker app");
  Check();
  if (AXUIElementPerformAction(pickerWindow, kAXRaiseAction) != kAXErrorSuccess) Fail(@"Unable to raise exact native picker parent window");
  AXUIElementRef sheet = (__bridge AXUIElementRef)picker[@"element"];
  if (AXUIElementPerformAction(sheet, kAXRaiseAction) != kAXErrorSuccess) {
    // AppKit sheets may not implement Raise; the exact window remains the required focus proof.
  }
  writable = false;
  if (AXUIElementIsAttributeSettable(app, kAXFocusedWindowAttribute, &writable) == kAXErrorSuccess && writable) {
    Check();
    if (AXUIElementSetAttributeValue(app, kAXFocusedWindowAttribute, pickerWindow) != kAXErrorSuccess) Fail(@"Unable to focus the exact picker parent window");
  }
  CFRelease(app);
  for (int attempt = 0; attempt < 20; attempt++) {
    @try { CheckKeyboardFocus(); return; } @catch (NSException *error) { if (attempt == 19) @throw; }
    usleep(100000);
  }
}
static NSDictionary *WherePopup(NSArray *nodes, NSDictionary *root) {
  NSMutableArray *matches = NSMutableArray.new;
  for (NSDictionary *node in Descendants(nodes, root)) {
    if ([node[@"ownerPid"] intValue] == target && ![node[@"readOnlyForeign"] boolValue] && [node[@"role"] isEqual:@"AXPopUpButton"] && [node[@"title"] isEqual:@"Where:"] && [node[@"value"] length] > 0) [matches addObject:node];
  }
  return Unique(matches, @"own native picker Where popup");
}
static NSString *AXStatusName(AXError status) {
  switch (status) {
    case kAXErrorSuccess: return @"kAXErrorSuccess";
    case kAXErrorFailure: return @"kAXErrorFailure";
    case kAXErrorIllegalArgument: return @"kAXErrorIllegalArgument";
    case kAXErrorInvalidUIElement: return @"kAXErrorInvalidUIElement";
    case kAXErrorCannotComplete: return @"kAXErrorCannotComplete";
    case kAXErrorActionUnsupported: return @"kAXErrorActionUnsupported";
    case kAXErrorAttributeUnsupported: return @"kAXErrorAttributeUnsupported";
    case kAXErrorNotImplemented: return @"kAXErrorNotImplemented";
    case kAXErrorAPIDisabled: return @"kAXErrorAPIDisabled";
    default: return @"AXErrorUnmapped";
  }
}
static AXError TryOwnAction(NSDictionary *node, NSString *action) {
  Check();
  AXUIElementRef el = (__bridge AXUIElementRef)node[@"element"];
  pid_t owner = -1;
  if ([node[@"readOnlyForeign"] boolValue] || AXUIElementGetPid(el, &owner) != kAXErrorSuccess || owner != target || ![node[@"enabled"] boolValue] || ![Actions(el) containsObject:action]) Fail(@"BLOCKED_PURE_AX_PATH: exact own native control lacks its advertised action");
  AXError status = AXUIElementPerformAction(el, (__bridge CFStringRef)action);
  NSDictionary *record = @{@"phase":@"native-action-result", @"ownerPid":@(owner), @"action":action, @"status":@(status), @"statusName":AXStatusName(status), @"role":node[@"role"], @"title":node[@"title"], @"value":node[@"value"], @"url":node[@"url"] ?: @"", @"nodeIndex":node[@"index"]};
  NSData *json = [NSJSONSerialization dataWithJSONObject:record options:0 error:nil];
  if (json) { fwrite(json.bytes, 1, json.length, stderr); fputc('\n', stderr); }
  return status;
}
static void RequireActionSuccess(AXError status, NSString *action) {
  if (status != kAXErrorSuccess) Fail([NSString stringWithFormat:@"BLOCKED_PURE_AX_PATH: native %@ returned %d (%@); no unproven alternative action attempted", action, status, AXStatusName(status)]);
}
static void OwnAction(NSDictionary *node, NSString *action) { RequireActionSuccess(TryOwnAction(node, action), action); }
static NSArray *OpenWhere(NSArray **outNodes, NSDictionary **outRoot, NSDictionary **outMenu) {
  NSArray *nodes = Tree();
  NSDictionary *root = FindDialog(nodes, @"", YES);
  NSDictionary *popup = WherePopup(nodes, root);
  NSMutableArray *menus = NSMutableArray.new;
  for (NSDictionary *n in Descendants(nodes, popup)) if ([n[@"role"] isEqual:@"AXMenu"] && [n[@"ownerPid"] intValue] == target) [menus addObject:n];
  if (!menus.count) {
    NSString *action = [popup[@"actions"] containsObject:@"AXPress"] ? @"AXPress" : @"AXShowMenu";
    OwnAction(popup, action);
    usleep(150000);
    nodes = Tree(); root = FindDialog(nodes, @"", YES); popup = WherePopup(nodes, root);
    for (NSDictionary *n in Descendants(nodes, popup)) if ([n[@"role"] isEqual:@"AXMenu"] && [n[@"ownerPid"] intValue] == target) [menus addObject:n];
  }
  NSDictionary *menu = Unique(menus, @"own native Where menu");
  NSMutableArray *items = NSMutableArray.new;
  for (NSDictionary *n in nodes) if ([n[@"parent"] isEqual:menu[@"index"]] && [n[@"role"] isEqual:@"AXMenuItem"] && [n[@"ownerPid"] intValue] == target && ![n[@"readOnlyForeign"] boolValue]) [items addObject:n];
  *outNodes = nodes; *outRoot = root; *outMenu = menu;
  return items;
}
static NSArray *ExpectedAncestry(NSString *directory, NSString *volume) {
  NSMutableArray *names = NSMutableArray.new;
  for (NSString *part in [directory.pathComponents reverseObjectEnumerator]) if (![part isEqual:@"/"]) [names addObject:part];
  [names addObject:volume];
  return names;
}
static BOOL TitlesMatch(NSArray *items, NSUInteger offset, NSArray *expected) {
  if (offset + expected.count > items.count) return NO;
  for (NSUInteger i = 0; i < expected.count; i++) if (![items[offset + i][@"title"] isEqual:expected[i]]) return NO;
  return YES;
}
static void VerifyWhere(NSString *directory, NSString *volume) {
  NSArray *nodes; NSDictionary *root, *menu;
  NSArray *items = OpenWhere(&nodes, &root, &menu);
  NSArray *expected = ExpectedAncestry(directory, volume);
  if (!TitlesMatch(items, 0, expected)) {
    Diagnostic(@"pure-AX-path-ancestry-mismatch");
    Fail(@"BLOCKED_PURE_AX_PATH: native Where ancestor sequence does not prove requested directory");
  }
  NSString *url = WherePopup(nodes, root)[@"url"];
  if (url.length) {
    NSURL *value = [NSURL URLWithString:url];
    if (!value.isFileURL || ![value.path.stringByStandardizingPath isEqual:directory]) Fail(@"BLOCKED_PURE_AX_PATH: native Where URL contradicts ancestor sequence");
  }
  OwnAction(menu, @"AXCancel");
}
static void WaitWhereValue(NSString *name) {
  for (int attempt = 0; attempt < 20; attempt++) {
    NSArray *nodes = Tree(); NSDictionary *root = FindDialog(nodes, @"", YES);
    if ([WherePopup(nodes, root)[@"value"] isEqual:name]) return;
    usleep(100000);
  }
  Diagnostic(@"pure-AX-path-location-not-updated");
  Fail(@"BLOCKED_PURE_AX_PATH: own native location did not move to selected component");
}
static void SelectExactNativeChild(NSArray *nodes, NSDictionary *browser, NSDictionary *item) {
  Check();
  NSDictionary *child = item, *container = nil;
  NSInteger index = [item[@"parent"] integerValue];
  while (index >= 0) {
    NSDictionary *ancestor = nodes[index];
    if ([ancestor[@"ownerPid"] intValue] != target || [ancestor[@"readOnlyForeign"] boolValue]) Fail(@"BLOCKED_NATIVE_LIST_SELECTION: native filename ancestry crosses an owner boundary");
    if ([@[@"AXList", @"AXTable", @"AXOutline"] containsObject:ancestor[@"role"]]) { container = ancestor; break; }
    if ([ancestor[@"index"] isEqual:browser[@"index"]]) break;
    child = ancestor; index = [ancestor[@"parent"] integerValue];
  }
  if (!container || !Inside(nodes, container, browser)) Fail(@"BLOCKED_NATIVE_LIST_SELECTION: exact browser filename has no supported native list ancestor");
  AXUIElementRef list = (__bridge AXUIElementRef)container[@"element"], chosen = (__bridge AXUIElementRef)child[@"element"];
  pid_t listPid = -1, childPid = -1;
  if (AXUIElementGetPid(list, &listPid) != kAXErrorSuccess || listPid != target || AXUIElementGetPid(chosen, &childPid) != kAXErrorSuccess || childPid != target) Fail(@"BLOCKED_NATIVE_LIST_SELECTION: native list/child identity changed");
  id actualChildren = Attr(list, kAXChildrenAttribute);
  BOOL direct = NO;
  if ([actualChildren isKindOfClass:NSArray.class]) for (id value in actualChildren) if (CFEqual((__bridge CFTypeRef)value, chosen)) { direct = YES; break; }
  if (!direct) Fail(@"BLOCKED_NATIVE_LIST_SELECTION: requested child is no longer directly exposed by this native list");
  Boolean writable = false;
  AXError capability = AXUIElementIsAttributeSettable(list, kAXSelectedChildrenAttribute, &writable);
  CFStringRef attribute = kAXSelectedChildrenAttribute;
  if ((capability != kAXErrorSuccess || !writable) && [child[@"role"] isEqual:@"AXRow"]) {
    attribute = kAXSelectedRowsAttribute;
    capability = AXUIElementIsAttributeSettable(list, attribute, &writable);
  }
  NSDictionary *metadata = @{@"phase":@"native-list-selection-capability", @"listIndex":container[@"index"], @"listRole":container[@"role"], @"childIndex":child[@"index"], @"childRole":child[@"role"], @"filenameIndex":item[@"index"], @"filename":item[@"value"], @"fileURL":item[@"url"], @"attribute":(__bridge NSString *)attribute, @"status":@(capability), @"statusName":AXStatusName(capability), @"settable":@(writable)};
  NSData *record = [NSJSONSerialization dataWithJSONObject:metadata options:0 error:nil];
  if (record) { fwrite(record.bytes, 1, record.length, stderr); fputc('\n', stderr); }
  if (capability != kAXErrorSuccess || !writable) {
    Diagnostic(@"native-list-selection-unsupported");
    Fail(@"BLOCKED_NATIVE_LIST_SELECTION: exact native list exposes neither writable SelectedChildren nor applicable SelectedRows; no filename action or rename fallback");
  }
  Check();
  AXUIElementRef filename = (__bridge AXUIElementRef)item[@"element"];
  pid_t filenamePid = -1;
  if (AXUIElementGetPid(filename, &filenamePid) != kAXErrorSuccess || filenamePid != target || ![Text(Attr(filename, kAXValueAttribute)) isEqual:item[@"value"]] || ![URLText(Attr(filename, kAXURLAttribute)) isEqual:item[@"url"]]) Fail(@"BLOCKED_NATIVE_LIST_SELECTION: exact native filename identity changed before selection");
  NSArray *selection = @[(__bridge id)chosen];
  AXError status = AXUIElementSetAttributeValue(list, attribute, (__bridge CFArrayRef)selection);
  NSDictionary *outcome = @{@"phase":@"native-list-selection-result", @"status":@(status), @"statusName":AXStatusName(status), @"attribute":(__bridge NSString *)attribute, @"listIndex":container[@"index"], @"childIndex":child[@"index"], @"filename":item[@"value"]};
  record = [NSJSONSerialization dataWithJSONObject:outcome options:0 error:nil];
  if (record) { fwrite(record.bytes, 1, record.length, stderr); fputc('\n', stderr); }
  RequireActionSuccess(status, (__bridge NSString *)attribute);
  BOOL verified = NO;
  for (int attempt = 0; attempt < 10 && !verified; attempt++) {
    Check();
    id readback = Attr(list, attribute);
    if ([readback isKindOfClass:NSArray.class] && [readback count] == 1) verified = CFEqual((__bridge CFTypeRef)[readback firstObject], chosen);
    if (!verified) usleep(100000);
  }
  if (!verified) { Diagnostic(@"native-list-selected-child-unproven"); Fail(@"BLOCKED_NATIVE_LIST_SELECTION: native selected-child readback did not retain the exact requested child"); }
}
static void NavigateWithoutFocus(NSString *directory, NSArray *initial, NSDictionary *initialPicker, NSString *focusReason) {
  Check();
  struct passwd *account = getpwuid(geteuid());
  if (!account || !account->pw_dir) Fail(@"BLOCKED_PURE_AX_PATH: same-uid home unavailable");
  NSString *home = [[NSString stringWithUTF8String:account->pw_dir] stringByStandardizingPath];
  directory = directory.stringByStandardizingPath;
  if (![directory hasPrefix:[home stringByAppendingString:@"/"]] || directory.pathComponents.count > 32) Fail(@"BLOCKED_PURE_AX_PATH: only bounded descendants of the actual same-uid home are supported");
  NSString *prefix = @"/";
  for (NSString *part in directory.pathComponents) {
    if ([part isEqual:@"/"]) continue;
    prefix = [prefix stringByAppendingPathComponent:part];
    struct stat info;
    if (lstat(prefix.fileSystemRepresentation, &info) || !S_ISDIR(info.st_mode) || S_ISLNK(info.st_mode)) Fail(@"BLOCKED_PURE_AX_PATH: directory component is missing, non-directory or symlink");
  }
  id volumeValue = nil;
  if (![[NSURL fileURLWithPath:@"/"] getResourceValue:&volumeValue forKey:NSURLVolumeNameKey error:nil] || ![volumeValue isKindOfClass:NSString.class] || ![volumeValue length]) Fail(@"BLOCKED_PURE_AX_PATH: filesystem root volume label unavailable");
  NSString *volume = volumeValue;
  NSArray *nodes; NSDictionary *root, *menu;
  NSArray *items = OpenWhere(&nodes, &root, &menu);
  if (!CFEqual((__bridge AXUIElementRef)initialPicker[@"element"], (__bridge AXUIElementRef)root[@"element"])) Fail(@"Native picker changed before pure AX path traversal");
  NSArray *expectedHome = ExpectedAncestry(home, volume);
  NSMutableArray *homeMatches = NSMutableArray.new;
  for (NSUInteger i = 0; i < items.count; i++) if (TitlesMatch(items, i, expectedHome)) [homeMatches addObject:items[i]];
  NSDictionary *homeItem = Unique(homeMatches, @"native Where home ancestor with verified filesystem-root sequence");
  Diagnostic(@"pure-AX-home-before-pick");
  OwnAction(homeItem, [homeItem[@"actions"] containsObject:@"AXPick"] ? @"AXPick" : @"AXPress");
  WaitWhereValue(home.lastPathComponent);
  Diagnostic(@"pure-AX-home-after-pick");
  VerifyWhere(home, volume);
  NSString *current = home;
  NSArray *parts = [[directory substringFromIndex:home.length + 1] pathComponents];
  for (NSString *component in parts) {
    nodes = Tree(); root = FindDialog(nodes, @"", YES);
    NSMutableArray *browsers = NSMutableArray.new;
    for (NSDictionary *n in Descendants(nodes, root)) if ([n[@"role"] isEqual:@"AXBrowser"] && [n[@"ownerPid"] intValue] == target && ![n[@"readOnlyForeign"] boolValue]) [browsers addObject:n];
    NSDictionary *browser = Unique(browsers, @"own native column browser");
    NSMutableArray *matches = NSMutableArray.new;
    for (NSDictionary *candidate in Descendants(nodes, browser)) {
      BOOL filename = [candidate[@"role"] isEqual:@"AXTextField"] && [candidate[@"subrole"] length] == 0 && [candidate[@"value"] isEqual:component] && [[NSURL URLWithString:candidate[@"url"]] isFileURL];
      if ([candidate[@"ownerPid"] intValue] != target || [candidate[@"readOnlyForeign"] boolValue] || (![@[@"AXCell", @"AXRow"] containsObject:candidate[@"role"]] && !filename)) continue;
      // AXValue is never mutated: a filename field would rename the entry.
      BOOL exact = NO;
      for (NSDictionary *n in Descendants(nodes, candidate)) if (ExactText(n, component)) { exact = YES; break; }
      if (exact) [matches addObject:candidate];
    }
    NSMutableArray *deepest = NSMutableArray.new;
    for (NSDictionary *candidate in matches) {
      BOOL ancestor = NO;
      for (NSDictionary *other in matches) if (candidate != other && Inside(nodes, other, candidate)) { ancestor = YES; break; }
      if (!ancestor) [deepest addObject:candidate];
    }
    if (deepest.count != 1) { Diagnostic(@"pure-AX-component-capability-unavailable"); Fail(@"BLOCKED_PURE_AX_PATH: next exact browser component is ambiguous or lacks advertised native capability"); }
    NSDictionary *item = deepest.firstObject;
    // Filename AXOpen returned AttributeUnsupported; require writable native list selection.
    SelectExactNativeChild(nodes, browser, item);
    current = [current stringByAppendingPathComponent:component];
    Diagnostic([@"pure-AX-component-after-" stringByAppendingString:component]);
    WaitWhereValue(component);
    VerifyWhere(current, volume);
  }
  if (![current isEqual:directory]) Fail(@"BLOCKED_PURE_AX_PATH: verified native path differs from requested directory");
  Diagnostic(@"pure-AX-final-directory-verified");
  nodes = Tree(); root = FindDialog(nodes, @"", YES);
  NSMutableArray *buttons = NSMutableArray.new;
  for (NSDictionary *n in Descendants(nodes, root)) if ([n[@"role"] isEqual:@"AXButton"] && [n[@"title"] isEqual:@"Open"] && [n[@"ownerPid"] intValue] == target && [n[@"enabled"] boolValue]) [buttons addObject:n];
  OwnAction(Unique(buttons, @"actual native Open folder button"), @"AXPress");
}
static void Choose(NSString *directory) {
  struct stat info;
  if (![directory isAbsolutePath] || lstat(directory.fileSystemRepresentation, &info) || !S_ISDIR(info.st_mode) || S_ISLNK(info.st_mode)) Fail(@"An existing absolute non-symlink directory is required");
  NSArray *initial = Tree();
  NSDictionary *pickerRoot = FindDialog(initial, @"", YES);
  Diagnostic(@"picker-before-focus");
  @try { FocusPicker(initial, pickerRoot); }
  @catch (NSException *focusError) {
    Diagnostic(@"picker-focus-unavailable");
    NavigateWithoutFocus(directory, initial, pickerRoot, focusError.reason);
    return;
  }
  Diagnostic(@"picker-after-focus");
  BOOL systemKeyboard = NO;
  Key(5, kCGEventFlagMaskCommand | kCGEventFlagMaskShift, NO); // Cmd-Shift-G in the PID-owned picker.
  NSDictionary *field = nil;
  for (int attempt = 0; attempt < 50 && !field; attempt++) {
    if (attempt == 15) {
      Diagnostic(@"picker-before-guarded-session-key-fallback");
      CheckKeyboardFocus();
      systemKeyboard = YES;
      Key(5, kCGEventFlagMaskCommand | kCGEventFlagMaskShift, YES);
    }
    usleep(100000);
    NSArray *nodes = Tree();
    NSMutableArray *goRoots = NSMutableArray.new;
    for (NSDictionary *root in nodes) {
      if (!NativeDialog(root)) continue;
      for (NSDictionary *n in Descendants(nodes, root)) {
        NSString *text = [NSString stringWithFormat:@"%@ %@ %@", n[@"title"], n[@"description"], n[@"value"]];
        if ([[text lowercaseString] containsString:@"go to"]) { [goRoots addObject:root]; break; }
      }
    }
    NSMutableArray *fields = NSMutableArray.new;
    for (NSDictionary *root in goRoots) {
      BOOL ancestor = NO;
      for (NSDictionary *other in goRoots) if (root != other && Inside(nodes, other, root)) { ancestor = YES; break; }
      if (ancestor) continue;
      for (NSDictionary *n in Descendants(nodes, root)) if ([n[@"role"] isEqual:@"AXTextField"] && ![fields containsObject:n]) [fields addObject:n];
    }
    if (fields.count == 1) field = fields.firstObject;
  }
  Diagnostic(@"picker-after-GoToFolder-shortcut");
  if (!field) Fail(@"Unambiguous native Go To Folder field unavailable after verified native focus and guarded keyboard delivery");
  Check();
  AXUIElementRef input = (__bridge AXUIElementRef)field[@"element"];
  if (AXUIElementSetAttributeValue(input, kAXValueAttribute, (__bridge CFStringRef)directory) != kAXErrorSuccess || ![Text(Attr(input, kAXValueAttribute)) isEqual:directory]) Fail(@"Native path entry was not accepted");
  if (AXUIElementSetAttributeValue(input, kAXFocusedAttribute, kCFBooleanTrue) != kAXErrorSuccess) Fail(@"Unable to focus PID-owned native path entry");
  Key(36, 0, systemKeyboard); // Native Return accepts Go To Folder, never a product IPC reply.
  usleep(400000);
  NSArray *nodes = Tree();
  NSDictionary *picker = FindDialog(nodes, @"", YES);
  NSMutableArray *buttons = NSMutableArray.new;
  for (NSDictionary *n in Descendants(nodes, picker)) if ([n[@"role"] isEqual:@"AXButton"] && [@[@"Open", @"Choose", @"Choose Folder", @"Select Folder"] containsObject:n[@"title"]] && [n[@"enabled"] boolValue]) [buttons addObject:n];
  Press(Unique(buttons, @"enabled native folder-selection button"));
}
int main(int argc, const char *argv[]) {
  @autoreleasepool {
    @try {
      Gate();
      if (argc < 3) Fail(@"Usage: helper command pid [startSec startUsec] [text button|path]");
      NSString *command = @(argv[1]); target = (pid_t)strtol(argv[2], NULL, 10);
      if (![command isEqual:@"identity"]) {
        if (argc < 5) Fail(@"Bound start identity is required");
        startSec = strtoull(argv[3], NULL, 10); startUsec = strtoull(argv[4], NULL, 10); bound = YES;
      }
      NSDictionary *identity = Check();
      id result;
      if ([command isEqual:@"identity"]) result = identity;
      else if ([command isEqual:@"list"]) result = Diagnostics(Tree());
      else if ([command isEqual:@"match"]) { if (argc != 6) Fail(@"Expected dialog text"); NSString *text = @(argv[5]); FindDialog(Tree(), text, [text isEqual:@"Select Folder"]); result = @{@"found":@YES}; }
      else if ([command isEqual:@"confirm"]) {
        if (argc != 7) Fail(@"Expected exact dialog text and button label");
        NSArray *nodes = Tree(); NSDictionary *root = FindDialog(nodes, @(argv[5]), NO);
        NSMutableArray *buttons = NSMutableArray.new;
        for (NSDictionary *node in Descendants(nodes, root)) if ([node[@"role"] isEqual:@"AXButton"] && ExactText(node, @(argv[6]))) [buttons addObject:node];
        Press(Unique(buttons, @"exact native confirmation button")); result = @{@"pressed":@(argv[6])};
      } else if ([command isEqual:@"choose"]) { if (argc != 6) Fail(@"Expected absolute folder path"); Choose(@(argv[5])); result = @{@"selected":@(argv[5])}; }
      else Fail(@"Unknown native command");
      NSData *json = [NSJSONSerialization dataWithJSONObject:result options:NSJSONWritingPrettyPrinted error:nil];
      if (!json) Fail(@"JSON encoding failed");
      fwrite(json.bytes, 1, json.length, stdout); fputc('\n', stdout); return 0;
    } @catch (NSException *error) { fprintf(stderr, "%s\n", error.reason.UTF8String); return 2; }
  }
}
