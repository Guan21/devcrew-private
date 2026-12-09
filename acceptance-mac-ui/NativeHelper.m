#import <Foundation/Foundation.h>
#import <ApplicationServices/ApplicationServices.h>
#include <libproc.h>
#include <sys/proc_info.h>
#include <sys/stat.h>
#include <unistd.h>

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
  for (NSString *name in @[@"AXSelected", @"AXSelectedRows", @"AXValue", @"AXURL", @"AXFocused"]) {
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
static void ExploreWhereOnly(NSArray *initial, NSDictionary *initialPicker, NSString *focusReason) {
  Check();
  NSDictionary *original = WherePopup(initial, initialPicker);
  NSArray *nodes = Tree();
  NSDictionary *root = FindDialog(nodes, @"", YES);
  NSDictionary *popup = WherePopup(nodes, root);
  if (!CFEqual((__bridge AXUIElementRef)initialPicker[@"element"], (__bridge AXUIElementRef)root[@"element"]) || !CFEqual((__bridge AXUIElementRef)original[@"element"], (__bridge AXUIElementRef)popup[@"element"]) || ![original[@"value"] isEqual:popup[@"value"]]) Fail(@"Native picker or exact Where popup changed before diagnostic expansion");
  Diagnostic(@"pure-AX-Where-before-expansion");
  AXUIElementRef el = (__bridge AXUIElementRef)popup[@"element"];
  NSArray *actions = Actions(el);
  NSString *action = [actions containsObject:@"AXPress"] ? @"AXPress" : ([actions containsObject:@"AXShowMenu"] ? @"AXShowMenu" : nil);
  if (!action) Fail(@"BLOCKED_NATIVE_FOCUS_UNAVAILABLE: own native Where popup advertises no Press/ShowMenu; action metadata retained");
  Check();
  pid_t owner = -1;
  if (AXUIElementGetPid(el, &owner) != kAXErrorSuccess || owner != target || ![popup[@"enabled"] boolValue]) Fail(@"Native Where popup owner or enabled state changed");
  if (AXUIElementPerformAction(el, (__bridge CFStringRef)action) != kAXErrorSuccess) Fail(@"BLOCKED_NATIVE_FOCUS_UNAVAILABLE: advertised own-native Where popup action failed");
  usleep(250000);
  Diagnostic(@"pure-AX-Where-after-expansion");
  NSMutableArray *popupNodes = NSMutableArray.new;
  NSMutableSet *seen = NSMutableSet.new;
  Walk(el, -1, 0, popupNodes, seen);
  NSDictionary *record = @{@"phase":@"pure-AX-Where-popup-subtree", @"focusFailure":focusReason ?: @"", @"action":action, @"rows":Diagnostics(popupNodes)};
  NSData *json = [NSJSONSerialization dataWithJSONObject:record options:0 error:nil];
  if (json) { fwrite(json.bytes, 1, json.length, stderr); fputc('\n', stderr); }
  Fail(@"BLOCKED_NATIVE_FOCUS_UNAVAILABLE: pure-AX Where menu diagnostics retained; absolute-path traversal awaits verified ancestor URL/action evidence");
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
    ExploreWhereOnly(initial, pickerRoot, focusError.reason);
    @throw;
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
