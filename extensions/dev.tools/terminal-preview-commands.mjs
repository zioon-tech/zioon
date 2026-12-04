const quote = value => `'${String(value).replace(/'/g, `'\\''`)}'`;
export function terminalPreviewCommand(path, offset, length, version = "") {
  const script = `
import os,json,base64,sys,mimetypes
try:
    p=os.path.expanduser(sys.argv[1])
    with open(p,'rb') as f:
        s=os.fstat(f.fileno())
        v='stat:'+':'.join(str(x) for x in (s.st_dev,s.st_ino,s.st_size,s.st_mtime_ns,s.st_ctime_ns))
        if sys.argv[4] and v!=sys.argv[4]: raise ValueError('文件已变化，请重新打开。')
        f.seek(int(sys.argv[2]))
        data=f.read(int(sys.argv[3]))
        final=os.fstat(f.fileno())
        if (s.st_mtime_ns,s.st_ctime_ns,s.st_size)!=(final.st_mtime_ns,final.st_ctime_ns,final.st_size): raise ValueError('文件已变化，请重新打开。')
    print(json.dumps({'ok':True,'size':s.st_size,'version':v,'base64':base64.b64encode(data).decode(),'mime':mimetypes.guess_type(p)[0]}))
except Exception as e: print(json.dumps({'ok':False,'error':str(e)}))
`;
  return `python3 -c ${quote(script)} ${quote(path)} ${Number(offset)} ${Number(length)} ${quote(version)}`;
}
